(module
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.goWords 200)

  (import "@pierre/wat-tools/common.wat")

  (func $goByte (param $p i32) (result i32)
    (select (i32.load8_u (local.get $p)) (i32.const 0) (i32.lt_u (local.get $p) (global.get $end))))

  ;; group order is the dispatch order in $goWordHl below
  (keyword-table $goWords $mem.goWords $mem.goWords+200
    (group $Token.keyword.control ;; 1: control
      "go" "else" "goto" "break" "defer" "range" "return" "select" "case"
      "default" "continue" "fallthrough")
    (group $Token.keyword.control+1536 "if" "for" "switch") ;; 2: control with a block
    (group $Token.keyword.declaration+256 "func")    ;; 3: declaration, next name is a function
    (group $Token.keyword.declaration+512 "type")    ;; 4: declaration, next name is a type
    (group $Token.keyword.declaration+768 "package") ;; 5: declaration, next name is a namespace
    (group $Token.keyword.declaration+1280 "struct") ;; 6: declaration, next `{` opens a struct body
    (group $Token.keyword.declaration ;; 7: declaration
      "var" "const" "map" "chan" "interface")
    (group $Token.keyword.import "import")  ;; 8: import
    (group $Token.type.builtin ;; 9: built-in types and constraints
      "int" "bool" "byte" "rune" "uint" "error" "string" "uintptr" "int8" "int16" "int32" "int64"
      "uint8" "uint16" "uint32" "uint64" "float32" "float64" "complex64" "complex128" "any"
      "comparable")
    (group $Token.boolean "true" "false") ;; 10: booleans
    (group $Token.constant.builtin "nil" "iota"))  ;; 11: built-in constants

  ;; Token in the low byte; the high byte selects keyword context:
  ;; 1=function, 2=type, 3=namespace, 5=struct body pending, 6=control header.
  (func $goWordHl (param $lhs i32) (param $rhs i32) (result i32)
    (keyword-table.value $goWords (local.get $lhs) (local.get $rhs)))

  (func $goIsOp (param $c i32) (result i32)
    (byteset.get "!%&*+-/<=>^|" (local.get $c)))

  ;; $expect is the pending next-name capture from $goWordHl, 4 for the name
  ;; after a receiver's closing paren (a method definition only when `(`
  ;; follows), or 5 between `struct` and its `{`. $recv is 1 inside the paren
  ;; that directly follows `func`. $typeGroup is the bracket depth inside a
  ;; grouped `type ( ... )` declaration, 0 outside one: at depth 1 each line
  ;; starts a new type spec, so a line break re-arms the type capture. $stack
  ;; holds two bits per open bracket: 0 for blocks, parens and brackets,
  ;; 1 for literals, 2 for `struct {`, and 3 for a pending statement block.
  ;; $literal allows a literal after a type or where Go can omit the type.
  ;; 3 marks a closing bracket and 2 the element type after it. Only the
  ;; latter can start a composite literal inside a pending control header.
  (func $hlGo
    (local $c i32)
    (local $c2 i32)
    (local $c3 i32)
    (local $gap i32)
    (local $lhs i32)
    (local $rhs i32)
    (local $after i32)
    (local $p i32)
    (local $kind i32)
    (local $hl i32)
    (local $expect i32)
    (local $member i32)
    (local $recv i32)
    (local $typeGroup i32)
    (local $stack i64)
    (local $literal i32)
    (local $element i32)
    (call $lexEmitLeadingContinuation)
    (block $done
      (loop $next
        (local.set $gap (global.get $ptr))
        (call $scanWhitespace)
        (if (i32.eq (local.get $typeGroup) (i32.const 1))
          (then
            (if (call $lexGapHasBreak (local.get $gap) (global.get $ptr))
              (then (local.set $expect (i32.const 2))))))
        (call $emitGap (local.get $gap) (global.get $ptr))
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $lhs (global.get $ptr))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (local.set $c2 (call $goByte (i32.add (global.get $ptr) (i32.const 1))))
        (local.set $c3 (call $goByte (i32.add (global.get $ptr) (i32.const 2))))
        ;; a branch that leaves $tail0 clears $member
        (block $tail0

        ;; `//` and `/*` comments; `///`, `//!`, `/**`, and `/*!` are doc
        ;; comments, but banners `////`, `/***`, and `/**/` are not
        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const "/"))
            (i32.or (i32.eq (local.get $c2) (i32.const "/")) (i32.eq (local.get $c2) (i32.const "*"))))
          (then
            (local.set $p (call $goByte (i32.add (global.get $ptr) (i32.const 3))))
            (local.set $hl
              (select
                (enum.get $Token.comment.doc)
                (enum.get $Token.comment)
                (i32.or
                  (i32.and
                    (i32.eq (local.get $c3) (local.get $c2))
                    (i32.and
                      (i32.ne (local.get $p) (local.get $c2))
                      (i32.ne (local.get $p) (i32.const "/"))))
                  (i32.eq (local.get $c3) (i32.const "!")))))
            (if (i32.eq (local.get $c2) (i32.const "/"))
              (then (call $lexLineComment (i32.const 2) (local.get $hl)))
              (else (call $lexBlockComment (i32.const 2) (local.get $hl))))
            (br $next)))

        (if (i32.or (i32.eq (local.get $c) (i32.const 34)) (i32.eq (local.get $c) (i32.const 39)))
          (then
            (call $lexString (local.get $c) (i32.const 0) (enum.get $Token.string))
            (br $tail0)))
        (if (i32.eq (local.get $c) (i32.const "`"))
          (then
            (call $lexRawString (i32.const "`") (i32.const 1) (enum.get $Token.string))
            (br $tail0)))

        (if (call $lexIsIdentStart (local.get $c))
          (then
            (local.set $element (i32.eq (local.get $literal) (i32.const 3)))
            (call $lexScanIdent)
            (local.set $rhs (global.get $ptr))
            (local.set $kind (call $goWordHl (local.get $lhs) (local.get $rhs)))
            (if (i32.ge_s (local.get $kind) (i32.const 0))
              (then
                (local.set $hl (i32.and (local.get $kind) (i32.const 255)))
                (local.set $kind (i32.shr_u (local.get $kind) (i32.const 8)))
                ;; a keyword clears a pending post-receiver (4) or struct (5) state
                (if (i32.ge_u (local.get $expect) (i32.const 4))
                  (then (local.set $expect (i32.const 0))))
                (if (i32.eq (local.get $kind) (i32.const 6))
                  (then (local.set $stack (i64.or (local.get $stack) (i64.const 3))))
                  (else
                    (if (local.get $kind)
                      (then (local.set $expect (local.get $kind))))))
                (local.set $literal (i32.eq (local.get $hl) (enum.get $Token.type.builtin))))
              (else
                (local.set $literal (i32.ne (local.get $expect) (i32.const 4)))
                ;; the position and byte after the name and its horizontal blanks
                (local.set $after (call $lexSkipSpaceAt (local.get $rhs)))
                (block $field
                  (br_if $field (i64.gt_u (i64.sub (i64.and (local.get $stack) (i64.const 3)) (i64.const 1)) (i64.const 1)))
                  (loop $comments
                    (br_if $field (i32.gt_u (i32.add (local.get $after) (i32.const 2)) (global.get $end)))
                    (br_if $field (i32.ne (i32.load16_u (local.get $after)) (i32.const "/*")))
                    (local.set $after (i32.add (local.get $after) (i32.const 2)))
                    (loop $stars
                      (local.set $after
                        (call $scanFindSpecial (local.get $after) (global.get $end) (i32.const "*") (i32.const 0) (i32.const 1)))
                      (br_if $field (i32.ne (call $goByte (local.get $after)) (i32.const "*")))
                      (local.set $after (i32.add (local.get $after) (i32.const 1)))
                      (br_if $stars (i32.ne (call $goByte (local.get $after)) (i32.const "/"))))
                    (local.set $after (call $lexSkipSpaceAt (i32.add (local.get $after) (i32.const 1))))
                    (br $comments)))
                (local.set $p (call $goByte (local.get $after)))
                ;; after a receiver, only a name with its own parameter list is
                ;; the method being defined; a name after `struct` is not `{`
                (if
                  (i32.or
                    (i32.eq (local.get $expect) (i32.const 5))
                    (i32.and (i32.eq (local.get $expect) (i32.const 4)) (i32.ne (local.get $p) (i32.const "("))))
                  (then (local.set $expect (i32.const 0))))
                (if (local.get $expect)
                  (then
                    (local.set $hl
                      (select
                        (enum.get $Token.function.definition)
                        (select
                          (enum.get $Token.namespace)
                          (enum.get $Token.type)
                          (i32.eq (local.get $expect) (i32.const 3)))
                        (i32.or
                          (i32.eq (local.get $expect) (i32.const 1))
                          (i32.eq (local.get $expect) (i32.const 4)))))
                    (if (i32.eq (local.get $hl) (enum.get $Token.function.definition))
                      (then (local.set $stack (i64.or (local.get $stack) (i64.const 3)))))
                    (local.set $expect (i32.const 0)))
                  (else
                    (if (i32.eq (local.get $p) (i32.const "("))
                      (then
                        (local.set $hl
                          (select
                            (enum.get $Token.function.method)
                            (enum.get $Token.function)
                            (local.get $member))))
                      (else
                        (local.set $kind (i32.wrap_i64 (i64.and (local.get $stack) (i64.const 3))))
                        (if
                          (i32.or
                            (local.get $member)
                            (i32.or
                              ;; composite literal key: `Key: value` inside `{ ... }` (not `:=` or `case`)
                              (i32.and
                                (i32.eq (local.get $kind) (i32.const 1))
                                (i32.and
                                  (i32.eq (local.get $p) (i32.const ":"))
                                  (i32.ne (call $goByte (i32.add (local.get $after) (i32.const 1))) (i32.const "="))))
                              ;; struct field: `Name Type`, `W, H Type`, `Items []T` (space before `[` skips `Generic[T]`)
                              (i32.and
                                (i32.eq (local.get $kind) (i32.const 2))
                                (i32.or
                                  (i32.or (byteset.get ",*<" (local.get $p)) (call $lexIsIdentStart (local.get $p)))
                                  (i32.and (i32.eq (local.get $p) (i32.const "[")) (i32.gt_u (local.get $after) (local.get $rhs)))))))
                          (then (local.set $hl (enum.get $Token.property)))
                          (else
                            (if (call $lexIsConstCase (local.get $lhs) (local.get $rhs))
                              (then (local.set $hl (enum.get $Token.constant)))
                              (else
                                (if
                                  (i32.le_u
                                    (i32.sub (local.get $c) (i32.const "A"))
                                    (i32.const 25))
                                  (then (local.set $hl (enum.get $Token.type)))
                                  (else (local.set $hl (enum.get $Token.variable))))))))))))))
            (if (i32.and (local.get $element) (local.get $literal))
              (then (local.set $literal (i32.const 2))))
            (call $emitTok (local.get $hl) (local.get $lhs) (local.get $rhs))
            (local.set $member (i32.const 0))
            (br $next)))

        (if
          (i32.or
            (call $lexIsDigit (local.get $c))
            (i32.and (i32.eq (local.get $c) (i32.const ".")) (call $lexIsDigit (local.get $c2))))
          (then
            (call $lexScanHexNumber (i32.const 1))
            (call $lexDecimalExponentAfterDot (local.get $lhs))
            (call $emitTok (enum.get $Token.number) (local.get $lhs) (global.get $ptr))
            (br $tail0)))

        (if (byteset.get "()[]{}" (local.get $c))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok (enum.get $Token.punctuation.bracket) (local.get $lhs) (global.get $ptr))
            ;; A paren right after `func` opens a receiver or a literal's
            ;; parameter list and ends the plain next-name capture; its close
            ;; re-arms the conditional one when a name follows on the same
            ;; line - a line break ends the statement instead. Braces end
            ;; any pending capture.
            (local.set $kind (i32.wrap_i64 (i64.and (local.get $stack) (i64.const 3))))
            (if (byteset.get ")]}" (local.get $c))
              (then
                (local.set $literal
                  (select (i32.const 3) (i32.eq (local.get $kind) (i32.const 2)) (i32.eq (local.get $c) (i32.const "]"))))
                (local.set $stack (i64.shr_u (local.get $stack) (i64.const 2)))
                (if (local.get $typeGroup)
                  (then
                    (local.set $typeGroup (i32.sub (local.get $typeGroup) (i32.const 1)))
                    ;; the group's own `)` must not leave a capture armed by
                    ;; the line break before it
                    (if (i32.eqz (local.get $typeGroup))
                      (then (local.set $expect (i32.const 0))))))
                (if (i32.and (i32.eq (local.get $c) (i32.const ")")) (local.get $recv))
                  (then
                    (local.set $recv (i32.const 0))
                    (if (call $lexIsIdentStart (call $goByte (call $lexSkipSpaceAt (global.get $ptr))))
                      (then (local.set $expect (i32.const 4))))))
                (if (i32.eq (local.get $c) (i32.const "}"))
                  (then
                    (local.set $recv (i32.const 0))
                    (local.set $expect (i32.const 0)))))
              (else
                (if (i32.eq (local.get $c) (i32.const "{"))
                  (then
                    (if (i32.eq (local.get $expect) (i32.const 5))
                      (then (local.set $kind (i32.const 2)))
                      (else
                        (if
                          (i32.and
                            (i32.eq (local.get $kind) (i32.const 3))
                            (i32.ne (local.get $literal) (i32.const 2)))
                          (then
                            (local.set $stack (i64.and (local.get $stack) (i64.const -4)))
                            (local.set $kind (i32.const 0)))
                          (else
                            (local.set $kind (i32.ne (local.get $literal) (i32.const 0))))))))
                  (else (local.set $kind (i32.const 0))))
                (local.set $literal (i32.eq (local.get $kind) (i32.const 1)))
                (local.set $stack
                  (i64.or (i64.shl (local.get $stack) (i64.const 2)) (i64.extend_i32_u (local.get $kind))))
                (if (local.get $typeGroup)
                  (then (local.set $typeGroup (i32.add (local.get $typeGroup) (i32.const 1)))))
                (if (i32.eq (local.get $c) (i32.const "("))
                  (then
                    (if (i32.and (i32.eq (local.get $expect) (i32.const 2)) (i32.eqz (local.get $typeGroup)))
                      (then (local.set $typeGroup (i32.const 1))))
                    (local.set $recv (i32.eq (local.get $expect) (i32.const 1)))
                    (local.set $expect (i32.const 0))))
                (if (i32.eq (local.get $c) (i32.const "{"))
                  (then
                    (local.set $recv (i32.const 0))
                    (local.set $expect (i32.const 0))))))
            (local.set $member (i32.const 0))
            (br $next)))
        ;; `.` puts the next name in member position
        (if (byteset.get ",.:;" (local.get $c))
          (then
            (if (i32.and (i32.eq (local.get $c) (i32.const ":")) (i32.eq (local.get $c2) (i32.const "=")))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
                (call $emitTok (enum.get $Token.operator) (local.get $lhs) (global.get $ptr))
                (br $tail0)))
            (if
              (i32.and
                (i32.eq (local.get $c) (i32.const "."))
                (i32.and (i32.eq (local.get $c2) (i32.const ".")) (i32.eq (local.get $c3) (i32.const "."))))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 3)))
                (call $emitTok (enum.get $Token.punctuation.delimiter) (local.get $lhs) (global.get $ptr))
                (br $tail0)))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok
              (enum.get $Token.punctuation.delimiter)
              (local.get $lhs)
              (global.get $ptr))
            (local.set $member (i32.eq (local.get $c) (i32.const ".")))
            (local.set $literal
              (i32.and
                (byteset.get ",:" (local.get $c))
                (i64.eq (i64.and (local.get $stack) (i64.const 3)) (i64.const 1))))
            (if (i32.eq (local.get $c) (i32.const ";"))
              (then
                (local.set $recv (i32.const 0))
                (local.set $expect (i32.const 0))))
            (br $next)))

        (if (call $goIsOp (local.get $c))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (if
              (i32.or
                (i32.eq (local.get $c2) (i32.const "="))
                (i32.and
                  (i32.eq (local.get $c) (local.get $c2))
                  (byteset.get "&+-<>|" (local.get $c))))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (if
                  (i32.and
                    (i32.or
                      (i32.eq (local.get $c) (i32.const "<"))
                      (i32.eq (local.get $c) (i32.const ">")))
                    (i32.eq (local.get $c3) (i32.const "=")))
                  (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))))
            (call $emitTok (enum.get $Token.operator) (local.get $lhs) (global.get $ptr))
            (br $tail0)))

        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (call $emitTok (enum.get $Token.none) (local.get $lhs) (global.get $ptr)))
        (local.set $literal (i32.const 0))
        (local.set $member (i32.const 0))
        (br $next))))
)
