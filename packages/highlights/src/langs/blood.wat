(module
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.bloodWords 288)
  (memory-region $mem.bloodStack 256)

  (import "@pierre/wat-tools/common.wat")
  (import "@pierre/wat-tools/sig.wat")

  ;; Low byte is the token; high byte encodes context:
  ;;   1 = expect function definition (fn)
  ;;   2 = expect type name (struct, enum, trait, type, service, layer, bundle)
  ;;   3 = expect namespace name (namespace)
  ;;   4 = contextual concurrency keyword before `{` (fork, all, race, race_ok)
  ;;   5 = contextual concurrency keyword before `{` or `(` (scope)
  ;;   6 = contextual concurrency keyword before `(` (with_timeout)
  ;;   7 = contextual prelude type before `<` (simd, buf)
  ;; `where` shares its hash features with `while`, so $bloodWordHl matches it directly.
  (keyword-table $bloodWords $mem.bloodWords $mem.bloodWords+288
    (group $Token.keyword.declaration+256 "fn")
    (group $Token.keyword.declaration+512
      "struct" "enum" "trait" "type" "service" "layer" "bundle")
    (group $Token.keyword.declaration+768 "namespace")
    (group $Token.keyword.declaration "let" "const" "impl" "test" "prop")
    (group $Token.keyword
      "pub" "priv" "mut" "move" "view" "linear" "shareable" "extern" "default" "dyn"
      "requires" "ensures" "needs" "fails" "from" "is" "quote")
    (group $Token.keyword.control
      "if" "else" "match" "loop" "while" "for" "in" "continue" "return" "break"
      "try" "catch" "defer" "errdefer" "provide" "assert" "fail")
    (group $Token.keyword.control+1024 "fork" "all" "race" "race_ok")
    (group $Token.keyword.control+1280 "scope")
    (group $Token.keyword.control+1536 "with_timeout")
    (group $Token.type.builtin+1792 "simd" "buf")
    (group $Token.type.builtin
      "bool" "str" "u8" "u16" "u32" "u64" "i8" "i16" "i32" "i64" "f16" "f32" "f64" "Self")
    (group $Token.boolean "true" "false")
    (group $Token.variable.special "self"))

  (func $bloodWordHl (param $lhs i32) (param $rhs i32) (result i32)
    (local $hl i32)
    (local.set $hl (keyword-table.value $bloodWords (local.get $lhs) (local.get $rhs)))
    (if (i32.eq (local.get $hl) (i32.const -1))
      (then
        (if
          (i32.and
            (i32.eq (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 5))
            (i64.eq
              (i64.and (i64.load (local.get $lhs)) (i64.const 0xffffffffff))
              (i64.const "where")))
          (then (return (enum.get $Token.keyword))))))
    (local.get $hl))

  ;; Raw string opener at $ptr: `r` followed by zero or more `#` and `"`.
  ;; Emits the opener as string and returns hashes + 1, or 0 with $ptr unmoved.
  (func $bloodRawOpen (result i32)
    (local $p i32)
    (local.set $p (i32.add (global.get $ptr) (i32.const 1)))
    (block $done
      (loop $hash
        (br_if $done (i32.ne (call $templateByte (local.get $p)) (i32.const "#")))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $hash)))
    (if (i32.ne (call $templateByte (local.get $p)) (i32.const 34))
      (then (return (i32.const 0))))
    (local.set $p (i32.add (local.get $p) (i32.const 1)))
    (call $emitTok (enum.get $Token.string) (global.get $ptr) (local.get $p))
    (local.set $p (i32.sub (local.get $p) (global.get $ptr)))
    (global.set $ptr (i32.add (global.get $ptr) (local.get $p)))
    (i32.sub (local.get $p) (i32.const 1)))

  ;; Scan raw string body to its closing `"` + $hashes `#` or $end.
  ;; Returns 1 when closed.
  (func $bloodRawBody (param $hashes i32) (result i32)
    (local $q i32)
    (local $seen i32)
    (block $done
      (loop $scan
        (global.set $ptr (call $lexFindByte (global.get $ptr) (i32.const 34)))
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $q (i32.add (global.get $ptr) (i32.const 1)))
        (local.set $seen (i32.const 0))
        (block $matchDone
          (loop $match
            (br_if $matchDone (i32.ge_u (local.get $seen) (local.get $hashes)))
            (br_if $matchDone (i32.ne (call $templateByte (local.get $q)) (i32.const "#")))
            (local.set $seen (i32.add (local.get $seen) (i32.const 1)))
            (local.set $q (i32.add (local.get $q) (i32.const 1)))
            (br $match)))
        (if (i32.eq (local.get $seen) (local.get $hashes))
          (then
            (global.set $ptr (local.get $q))
            (return (i32.const 1))))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (br $scan)))
    (i32.const 0))

  ;; Scan a `"` or `"""` string body in a single SIMD pass via $scanFind3.
  ;; Both ordinary and block strings in Blood span literal line breaks and
  ;; support backslash escapes, `$$`, `$name`, and `${expr}` interpolation.
  ;; Returns 1 past closing quote, 2 past `${`, or 0 at $end.
  (func $bloodStringBody (param $triple i32) (param $seg i32) (param $skipBraced i32) (result i32)
    (local $c i32)
    (block $done
      (loop $scan
        (global.set $ptr
          (call $scanFind3 (global.get $ptr) (i32.const 34) (i32.const 92) (i32.const "$")))
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (if (i32.eq (local.get $c) (i32.const 34))
          (then
            (if
              (i32.or
                (i32.eqz (local.get $triple))
                (i32.and
                  (i32.eq
                    (call $templateByte (i32.add (global.get $ptr) (i32.const 1)))
                    (i32.const 34))
                  (i32.eq
                    (call $templateByte (i32.add (global.get $ptr) (i32.const 2)))
                    (i32.const 34))))
              (then
                (global.set $ptr
                  (i32.add
                    (global.get $ptr)
                    (select (i32.const 3) (i32.const 1) (local.get $triple))))
                (call $emitTok (enum.get $Token.string) (local.get $seg) (global.get $ptr))
                (return (i32.const 1))))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (br $scan)))
        (if (i32.eq (local.get $c) (i32.const 92))
          (then
            (drop (call $stringEscapeAt (local.get $seg)))
            (local.set $seg (global.get $ptr))
            (br $scan)))
        (local.set $seg (call $stringDollarAt (local.get $seg) (i32.const 1) (local.get $skipBraced)))
        (br_if $scan (i32.ge_s (local.get $seg) (i32.const 0)))
        (return (i32.const 2))))
    (call $emitTok (enum.get $Token.string) (local.get $seg) (global.get $ptr))
    (i32.const 0))

  ;; Update $sigAngle for `<` and `>` inside an active parameter list, ignoring
  ;; `->` and `=>` arrows.
  (func $bloodSigAngles (param $p i32) (param $e i32)
    (local $c i32)
    (local $prev i32)
    (block $done
      (loop $l
        (br_if $done (i32.ge_u (local.get $p) (local.get $e)))
        (local.set $c (i32.load8_u (local.get $p)))
        (if (i32.eq (local.get $c) (i32.const "<"))
          (then (global.set $sigAngle (i32.add (global.get $sigAngle) (i32.const 1))))
          (else
            (if
              (i32.and
                (i32.eq (local.get $c) (i32.const ">"))
                (i32.and
                  (i32.ne (local.get $prev) (i32.const "-"))
                  (i32.ne (local.get $prev) (i32.const "="))))
              (then (call $sigAngleDrop (i32.const 1))))))
        (local.set $prev (local.get $c))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $l))))

  (func $bloodIsOp (param $c i32) (result i32)
    (byteset.get "!%&*+-/<=>?^|~" (local.get $c)))

  ;; Checkpointed state:
  ;; - $expect: 1=fn decl, 2=type decl, 3=namespace decl
  ;; - $member: 1 after `.`
  ;; - $rawOpen: raw string hash count + 1
  ;; - $strKind: 1=`"`, 2=`"""`, with $seg holding unemitted start (0 across chunks)
  ;; - $interp / $interpKind: active `${...}` brace depth and enclosing string kind
  ;; - $stackBytes: bytes used in $mem.bloodStack. Blood allows 128 active
  ;;   interpolations. The innermost stays in locals, leaving up to 127
  ;;   two-byte outer frames, each (kind << 14) | braceDepth.
  (func $hlBlood
    (local $c i32)
    (local $c2 i32)
    (local $c3 i32)
    (local $gap i32)
    (local $lhs i32)
    (local $rhs i32)
    (local $p i32)
    (local $kind i32)
    (local $ctx i32)
    (local $hl i32)
    (local $expect i32)
    (local $member i32)
    (local $rawOpen i32)
    (local $strKind i32)
    (local $seg i32)
    (local $interp i32)
    (local $interpKind i32)
    (local $stackBytes i32)
    (local $frame i32)
    (local $status i32)
    (call $lexEmitLeadingContinuation)
    (block $done
      (loop $next
        ;; resume an open raw string body
        (if
          (i32.and
            (i32.ne (local.get $rawOpen) (i32.const 0))
            (i32.lt_u (global.get $ptr) (global.get $end)))
          (then
            (local.set $lhs (global.get $ptr))
            (if (call $bloodRawBody (i32.sub (local.get $rawOpen) (i32.const 1)))
              (then (local.set $rawOpen (i32.const 0))))
            (call $emitTok (enum.get $Token.string) (local.get $lhs) (global.get $ptr))
            (br $next)))

        ;; resume an open `"` or `"""` string body (also flushes an opener at $end)
        (if (local.get $strKind)
          (then
            (local.set $status
              (call $bloodStringBody
                (i32.eq (local.get $strKind) (i32.const 2))
                (select (local.get $seg) (global.get $ptr) (local.get $seg))
                ;; Keep `${` as text when pushing would lose an outer frame or truncate its depth.
                (i32.or
                  (i32.ge_u (local.get $stackBytes) (i32.const 254))
                  (i32.gt_u (local.get $interp) (i32.const 0x3fff)))))
            (local.set $seg (i32.const 0))
            (if (i32.eq (local.get $status) (i32.const 2))
              (then
                ;; push outer interpolation frame if already nested inside `${...}`
                (if (local.get $interp)
                  (then
                    (i32.store16
                      (i32.add (i32.const $mem.bloodStack) (local.get $stackBytes))
                      (i32.or (i32.shl (local.get $interpKind) (i32.const 14)) (local.get $interp)))
                    (local.set $stackBytes (i32.add (local.get $stackBytes) (i32.const 2)))))
                (local.set $interpKind (local.get $strKind))
                (local.set $interp (i32.const 1))
                (local.set $strKind (i32.const 0)))
              (else
                (if (i32.eq (local.get $status) (i32.const 1))
                  (then (local.set $strKind (i32.const 0))))))
            (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
            (br $next)))

        ;; shared tails: $opTok clears $sigPattern; $tok emits [$lhs,$ptr) as $hl
        ;; and clears $member and $expect.
        (block $tok
        (block $opTok
        (local.set $gap (global.get $ptr))
        (call $scanWhitespace)
        (call $emitGap (local.get $gap) (global.get $ptr))
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $lhs (global.get $ptr))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (local.set $c2 (call $templateByte (i32.add (global.get $ptr) (i32.const 1))))
        (local.set $c3 (call $templateByte (i32.add (global.get $ptr) (i32.const 2))))

        ;; shebang on first line of document
        (if
          (i32.and
            (i32.eq (local.get $lhs) (global.get $docStart))
            (i32.and (i32.eq (local.get $c) (i32.const "#")) (i32.eq (local.get $c2) (i32.const "!"))))
          (then
            (call $lexLineComment (i32.const 2) (enum.get $Token.comment))
            (br $next)))

        ;; `//` line comments and `///` doc comments (no `/* */` in Blood)
        (if
          (i32.and (i32.eq (local.get $c) (i32.const "/")) (i32.eq (local.get $c2) (i32.const "/")))
          (then
            (call $lexLineComment
              (i32.const 2)
              (select
                (enum.get $Token.comment.doc)
                (enum.get $Token.comment)
                (i32.eq (local.get $c3) (i32.const "/"))))
            (br $next)))

        ;; attributes and pins: `@name`, `@#name`, `@a.b`
        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const "@"))
            (i32.or
              (call $lexIsIdentStart (local.get $c2))
              (i32.and
                (i32.eq (local.get $c2) (i32.const "#"))
                (call $lexIsIdentStart (local.get $c3)))))
          (then
            (global.set $ptr
              (i32.add
                (global.get $ptr)
                (select (i32.const 2) (i32.const 1) (i32.eq (local.get $c2) (i32.const "#")))))
            (block $attrDone
              (loop $attrPart
                (call $scanIdentRun (i32.const "_"))
                (br_if $attrDone
                  (i32.eqz
                    (i32.and
                      (i32.eq (call $templateByte (global.get $ptr)) (i32.const "."))
                      (call $lexIsIdentStart
                        (call $templateByte (i32.add (global.get $ptr) (i32.const 1)))))))
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (br $attrPart)))
            (call $emitTok (enum.get $Token.attribute) (local.get $lhs) (global.get $ptr))
            (local.set $member (i32.const 0))
            (br $next)))

        ;; quote holes and splices: `${`, `$(name)`, `$name`
        (if (i32.eq (local.get $c) (i32.const "$"))
          (then
            (if (i32.eq (local.get $c2) (i32.const "{"))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
                (local.set $hl (enum.get $Token.punctuation.special))
                (br $opTok)))
            (if
              (i32.and
                (i32.eq (local.get $c2) (i32.const "("))
                (call $lexIsIdentStart (local.get $c3)))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
                (call $scanIdentRun (i32.const "_"))
                (if (i32.eq (call $templateByte (global.get $ptr)) (i32.const ")"))
                  (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))
                (local.set $hl (enum.get $Token.string.special.symbol))
                (br $opTok)))
            (if (i32.and (call $lexIsIdentStart (local.get $c2)) (i32.ne (local.get $c2) (i32.const "$")))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (call $scanIdentRun (i32.const "_"))
                (local.set $hl (enum.get $Token.string.special.symbol))
                (br $opTok)))))

        ;; raw strings `r"..."`, `r#"..."#`
        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const "r"))
            (i32.or (i32.eq (local.get $c2) (i32.const 34)) (i32.eq (local.get $c2) (i32.const "#"))))
          (then
            (local.set $rawOpen (call $bloodRawOpen))
            (if (local.get $rawOpen)
              (then
                (local.set $member (i32.const 0))
                (local.set $expect (i32.const 0))
                (global.set $sigPattern (i32.const 0))
                (br $next)))))

        ;; bytes / c strings: `b"..."`, `c"..."` (no interpolation)
        (if
          (i32.and
            (i32.or (i32.eq (local.get $c) (i32.const "b")) (i32.eq (local.get $c) (i32.const "c")))
            (i32.and
              (i32.eq (local.get $c2) (i32.const 34))
              (i32.or
                (i32.ne (local.get $c3) (i32.const 34))
                (i32.ne (call $templateByte (i32.add (global.get $ptr) (i32.const 3))) (i32.const 34)))))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok (enum.get $Token.string) (local.get $lhs) (global.get $ptr))
            (call $lexString (i32.const 34) (i32.const 1) (enum.get $Token.string))
            (local.set $member (i32.const 0))
            (local.set $expect (i32.const 0))
            (global.set $sigPattern (i32.const 0))
            (br $next)))

        ;; `"""` block strings and `"` strings
        (if (i32.eq (local.get $c) (i32.const 34))
          (then
            (local.set $seg (local.get $lhs))
            (if (i32.and (i32.eq (local.get $c2) (i32.const 34)) (i32.eq (local.get $c3) (i32.const 34)))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 3)))
                (local.set $strKind (i32.const 2)))
              (else
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (local.set $strKind (i32.const 1))))
            (local.set $member (i32.const 0))
            (local.set $expect (i32.const 0))
            (global.set $sigPattern (i32.const 0))
            (br $next)))

        ;; char literals `'...'`
        (if (i32.eq (local.get $c) (i32.const 39))
          (then
            (call $lexString (i32.const 39) (i32.const 0) (enum.get $Token.string))
            (local.set $member (i32.const 0))
            (local.set $expect (i32.const 0))
            (global.set $sigPattern (i32.const 0))
            (br $next)))

        ;; numbers: integer-only tuple index in member context (`t.0.0`), else full number
        (if (call $lexIsDigit (local.get $c))
          (then
            (if (local.get $member)
              (then
                (block $idxDone
                  (loop $idx
                    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                    (br_if $idxDone (i32.ge_u (global.get $ptr) (global.get $end)))
                    (br_if $idx (call $lexIsDigit (i32.load8_u (global.get $ptr)))))))
              (else (call $lexScanNumber)))
            (local.set $hl (enum.get $Token.number))
            (br $opTok)))

        ;; identifiers, raw identifiers (`r#ident`), and keywords
        (if (i32.and (call $lexIsIdentStart (local.get $c)) (i32.ne (local.get $c) (i32.const "$")))
          (then
            (if
              (i32.and
                (i32.eq (local.get $c) (i32.const "r"))
                (i32.and
                  (i32.eq (local.get $c2) (i32.const "#"))
                  (i32.and (call $lexIsIdentStart (local.get $c3)) (i32.ne (local.get $c3) (i32.const "$")))))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
                (call $scanIdentRun (i32.const "_"))
                (local.set $kind (i32.const -1)))
              (else
                (call $scanIdentRun (i32.const "_"))
                (local.set $kind
                  (select
                    (i32.const -1)
                    (call $bloodWordHl (local.get $lhs) (global.get $ptr))
                    (i32.or (local.get $member) (i32.ne (local.get $expect) (i32.const 0)))))))
            (local.set $rhs (global.get $ptr))
            (local.set $p (call $lexSkipSpaceAt (local.get $rhs)))
            ;; validate contextual keywords (high byte 4..7)
            (if (i32.ge_s (local.get $kind) (i32.const 1024))
              (then
                (local.set $ctx (i32.shr_u (local.get $kind) (i32.const 8)))
                (local.set $c2 (call $templateByte (local.get $p)))
                (if (i32.eq (local.get $ctx) (i32.const 4))
                  (then
                    (if (i32.ne (local.get $c2) (i32.const "{"))
                      (then (local.set $kind (i32.const -1))))))
                (if (i32.eq (local.get $ctx) (i32.const 5))
                  (then
                    (if
                      (i32.and (i32.ne (local.get $c2) (i32.const "{")) (i32.ne (local.get $c2) (i32.const "(")))
                      (then (local.set $kind (i32.const -1))))))
                (if (i32.eq (local.get $ctx) (i32.const 6))
                  (then
                    (if (i32.ne (local.get $c2) (i32.const "("))
                      (then (local.set $kind (i32.const -1))))))
                (if (i32.eq (local.get $ctx) (i32.const 7))
                  (then
                    (if (i32.ne (local.get $c2) (i32.const "<"))
                      (then (local.set $kind (i32.const -1))))))))

            (if (i32.ge_s (local.get $kind) (i32.const 0))
              (then
                (local.set $hl (i32.and (local.get $kind) (i32.const 255)))
                (local.set $ctx (i32.shr_u (local.get $kind) (i32.const 8)))
                (if (i32.le_u (local.get $ctx) (i32.const 3))
                  (then (local.set $expect (local.get $ctx))))
                ;; keep $sigPattern across parameter modifiers like `mut`, `move`, `view`
                (if
                  (i32.and
                    (call $sigActive)
                    (i32.ne (local.get $hl) (enum.get $Token.keyword)))
                  (then (global.set $sigPattern (i32.const 0)))))
              (else
                (if (local.get $expect)
                  (then
                    ;; companion fn qualifier (`fn Line.total`) and dotted namespace (`namespace shop.cart`)
                    ;; keep $expect across the dot until the final segment
                    (if
                      (i32.and
                        (i32.eq (call $templateByte (local.get $p)) (i32.const "."))
                        (i32.or (i32.eq (local.get $expect) (i32.const 1)) (i32.eq (local.get $expect) (i32.const 3))))
                      (then
                        (local.set $hl
                          (select
                            (enum.get $Token.namespace)
                            (select
                              (enum.get $Token.type)
                              (enum.get $Token.namespace)
                              (i32.le_u (i32.sub (local.get $c) (i32.const "A")) (i32.const 25)))
                            (i32.eq (local.get $expect) (i32.const 3)))))
                      (else
                        (local.set $hl
                          (select
                            (enum.get $Token.function.definition)
                            (select
                              (enum.get $Token.type)
                              (enum.get $Token.namespace)
                              (i32.eq (local.get $expect) (i32.const 2)))
                            (i32.eq (local.get $expect) (i32.const 1))))
                        (if (i32.eq (local.get $expect) (i32.const 1))
                          (then
                            (global.set $sigFnPend (i32.const 1))
                            (global.set $sigFnAngle (i32.const 0))))
                        (local.set $expect (i32.const 0)))))
                  (else
                    (if (local.get $member)
                      (then
                        (if (i32.le_u (i32.sub (local.get $c) (i32.const "A")) (i32.const 25))
                          (then (local.set $hl (enum.get $Token.constructor)))
                          (else
                            (local.set $hl
                              (select
                                (enum.get $Token.function.method)
                                (enum.get $Token.property)
                                (i32.eq (call $templateByte (local.get $p)) (i32.const "(")))))))
                      (else
                        (if
                          (i32.and
                            (i32.and (call $sigActive) (global.get $sigPattern))
                            (i32.eqz (global.get $sigObscure)))
                          (then (local.set $hl (enum.get $Token.variable.parameter)))
                          (else
                            (if (i32.eq (call $templateByte (local.get $p)) (i32.const "("))
                              (then
                                (local.set $hl
                                  (select
                                    (enum.get $Token.constructor)
                                    (enum.get $Token.function)
                                    (i32.le_u (i32.sub (local.get $c) (i32.const "A")) (i32.const 25)))))
                              (else
                                (if (call $lexIsConstCase (local.get $lhs) (local.get $rhs))
                                  (then (local.set $hl (enum.get $Token.constant)))
                                  (else
                                    (local.set $hl
                                      (select
                                        (enum.get $Token.type)
                                        (enum.get $Token.variable)
                                        (i32.le_u (i32.sub (local.get $c) (i32.const "A")) (i32.const 25))))))))))))))
                (global.set $sigPattern (i32.const 0))))
            (call $emitTok (local.get $hl) (local.get $lhs) (local.get $rhs))
            (local.set $member (i32.const 0))
            (br $next)))

        ;; brackets, including `${...}` interpolation closing `}` and fn signature tracking
        (if (byteset.get "()[]{}" (local.get $c))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (if (local.get $interp)
              (then
                (if (i32.eq (local.get $c) (i32.const "{"))
                  (then (local.set $interp (i32.add (local.get $interp) (i32.const 1)))))
                (if (i32.eq (local.get $c) (i32.const "}"))
                  (then
                    (local.set $interp (i32.sub (local.get $interp) (i32.const 1)))
                    (if (i32.eqz (local.get $interp))
                      (then
                        (local.set $strKind (local.get $interpKind))
                        ;; pop outer interpolation frame if present
                        (if (local.get $stackBytes)
                          (then
                            (local.set $stackBytes (i32.sub (local.get $stackBytes) (i32.const 2)))
                            (local.set $frame
                              (i32.load16_u (i32.add (i32.const $mem.bloodStack) (local.get $stackBytes))))
                            (local.set $interpKind (i32.shr_u (local.get $frame) (i32.const 14)))
                            (local.set $interp (i32.and (local.get $frame) (i32.const 0x3fff))))
                          (else (local.set $interpKind (i32.const 0))))
                        (local.set $seg (global.get $ptr))
                        (local.set $hl (enum.get $Token.punctuation.special))
                        (br $tok)))))))
            (if (i32.eq (local.get $c) (i32.const "("))
              (then
                (global.set $sigParens (i32.add (global.get $sigParens) (i32.const 1)))
                (if (i32.eqz (global.get $sigFnAngle))
                  (then
                    (if (global.get $sigFnPend)
                      (then (call $sigMark)))
                    (global.set $sigFnPend (i32.const 0))))
                (global.set $sigPattern (i32.const 1)))
              (else
                (global.set $sigPattern (i32.const 0))
                (if (i32.eq (local.get $c) (i32.const ")"))
                  (then
                    (if (call $sigActive)
                      (then (call $sigUnmark)))
                    (if (i32.gt_u (global.get $sigParens) (i32.const 0))
                      (then (global.set $sigParens (i32.sub (global.get $sigParens) (i32.const 1))))))
                  (else
                    (if (i32.and (global.get $sigFnPend) (i32.eqz (global.get $sigFnAngle)))
                      (then (global.set $sigFnPend (i32.const 0))))
                    (if (call $sigActive)
                      (then
                        (if (byteset.get "[{" (local.get $c))
                          (then (global.set $sigObscure (i32.add (global.get $sigObscure) (i32.const 1))))
                          (else
                            (if (i32.gt_u (global.get $sigObscure) (i32.const 0))
                              (then (global.set $sigObscure (i32.sub (global.get $sigObscure) (i32.const 1)))))))))))))
            (local.set $hl (enum.get $Token.punctuation.bracket))
            (br $tok)))

        ;; `..`, `..=`, `...` range operators vs `.` member access / dotted decl path
        (if (i32.eq (local.get $c) (i32.const "."))
          (then
            (if (i32.eq (local.get $c2) (i32.const "."))
              (then
                (global.set $ptr
                  (i32.add
                    (global.get $ptr)
                    (select
                      (i32.const 3)
                      (i32.const 2)
                      (i32.or (i32.eq (local.get $c3) (i32.const "=")) (i32.eq (local.get $c3) (i32.const "."))))))
                (local.set $hl (enum.get $Token.operator))
                (br $opTok)))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok (enum.get $Token.punctuation.delimiter) (local.get $lhs) (global.get $ptr))
            (if (i32.or (i32.eq (local.get $expect) (i32.const 1)) (i32.eq (local.get $expect) (i32.const 3)))
              (then (local.set $member (i32.const 0)))
              (else
                (local.set $member (i32.const 1))
                (local.set $expect (i32.const 0))))
            (global.set $sigPattern (i32.const 0))
            (br $next)))

        ;; delimiters `,`, `;`, `:`, `::`
        (if (byteset.get ",;:" (local.get $c))
          (then
            (global.set $ptr
              (i32.add
                (global.get $ptr)
                (select
                  (i32.const 2)
                  (i32.const 1)
                  (i32.and (i32.eq (local.get $c) (i32.const ":")) (i32.eq (local.get $c2) (i32.const ":"))))))
            (global.set $sigPattern
              (i32.and
                (i32.eq (local.get $c) (i32.const ","))
                (i32.and (i32.eqz (global.get $sigObscure)) (i32.eqz (global.get $sigAngle)))))
            (if
              (i32.and
                (i32.eq (local.get $c) (i32.const ";"))
                (i32.and (call $sigActive) (i32.eqz (global.get $sigObscure))))
              (then (call $sigUnmark)))
            (local.set $hl (enum.get $Token.punctuation.delimiter))
            (br $tok)))

        ;; operators
        (if (call $bloodIsOp (local.get $c))
          (then
            (block $opDone
              (loop $op
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (br_if $opDone (i32.ge_u (global.get $ptr) (global.get $end)))
                (local.set $c2 (i32.load8_u (global.get $ptr)))
                (br_if $opDone (i32.eqz (call $bloodIsOp (local.get $c2))))
                ;; do not swallow a `//` comment after an operator
                (br_if $opDone
                  (i32.and
                    (i32.eq (local.get $c2) (i32.const "/"))
                    (i32.eq (call $templateByte (i32.add (global.get $ptr) (i32.const 1))) (i32.const "/"))))
                (br $op)))
            (if (global.get $sigFnPend)
              (then (call $sigAngleOps (local.get $lhs) (global.get $ptr))))
            (if (call $sigActive)
              (then (call $bloodSigAngles (local.get $lhs) (global.get $ptr))))
            (local.set $hl (enum.get $Token.operator))
            (br $opTok)))

        ;; fallback: advance one UTF-8 code point
        (global.set $ptr (call $utf8SpanEnd (i32.add (global.get $ptr) (i32.const 1)) (global.get $end)))
        (local.set $hl (enum.get $Token.none)))
        (global.set $sigPattern (i32.const 0)))
        (call $emitTok (local.get $hl) (local.get $lhs) (global.get $ptr))
        (local.set $member (i32.const 0))
        (local.set $expect (i32.const 0))
        (br $next)))
    (global.set $liveStackBytes (local.get $stackBytes)))
)
