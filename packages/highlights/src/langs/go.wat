(module
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.goWords 208)

  (import "@pierre/wat-tools/common.wat")

  (func $goByte (param $p i32) (result i32)
    (select (i32.load8_u (local.get $p)) (i32.const 0) (i32.lt_u (local.get $p) (global.get $end))))

  ;; group order is the dispatch order in $goWordHl below
  (keyword-table $goWords $mem.goWords $mem.goWords+208
    (group $Token.keyword.control ;; 1: control
      "go" "if" "for" "else" "goto" "break" "defer" "range" "return" "select" "switch"
      "default" "continue" "fallthrough")
    (group $Token.keyword.declaration+256 "func")    ;; 2: declaration, next name is a function
    (group $Token.keyword.declaration+512 "type")    ;; 3: declaration, next name is a type
    (group $Token.keyword.declaration+768 "package") ;; 4: declaration, next name is a namespace
    (group $Token.keyword.declaration ;; 5: declaration
      "var" "const" "map" "chan" "interface")
    (group $Token.keyword.import "import")  ;; 6: import
    (group $Token.type.builtin ;; 7: built-in types and constraints
      "int" "bool" "byte" "rune" "uint" "error" "string" "uintptr" "int8" "int16" "int32" "int64"
      "uint8" "uint16" "uint32" "uint64" "float32" "float64" "complex64" "complex128" "any"
      "comparable")
    (group $Token.boolean "true" "false") ;; 8: booleans
    (group $Token.constant.builtin "nil" "iota")  ;; 9: built-in constants
    (group $Token.keyword.declaration+1280 "struct") ;; 10: declaration, next `{` is a field body
    (group $Token.keyword.control+1536 "case"))      ;; 11: control, a `:` before the clause ends is not a key

  ;; Token in the low byte; the high byte selects the next-name capture:
  ;; 1=function, 2=type, 3=namespace, 5=struct, 6=case.
  (func $goWordHl (param $lhs i32) (param $rhs i32) (result i32)
    (keyword-table.value $goWords (local.get $lhs) (local.get $rhs)))

  (func $goIsOp (param $c i32) (result i32)
    (byteset.get "!%&*+-/<=>^|" (local.get $c)))

  ;; 1 for a name ending at $rhs that is followed by a `:` that is not `:=`
  ;; and by a value on the same line, as in a literal key `Port: 8080`; a
  ;; label stands alone on its line.
  (func $goIsKey (param $rhs i32) (result i32)
    (local $p i32)
    (local.set $p (call $lexSkipSpaceAt (local.get $rhs)))
    (if (i32.ne (call $goByte (local.get $p)) (i32.const ":"))
      (then (return (i32.const 0))))
    (if (i32.eq (call $goByte (i32.add (local.get $p) (i32.const 1))) (i32.const "="))
      (then (return (i32.const 0))))
    (local.set $p
      (call $goByte (call $lexSkipSpaceAt (i32.add (local.get $p) (i32.const 1)))))
    (i32.eqz
      (i32.or
        (i32.or (i32.eqz (local.get $p)) (i32.eq (local.get $p) (i32.const 10)))
        (i32.or (i32.eq (local.get $p) (i32.const 13)) (i32.eq (local.get $p) (i32.const "/"))))))

  ;; $expect is the pending next-name capture from $goWordHl, or 4 for the
  ;; name after a receiver's closing paren, which is a method definition only
  ;; when its own parameter list follows - `func (s *T) Name(` - and an
  ;; ordinary name otherwise, as in a literal's result type `func(x int) T {`.
  ;; $recv is 1 inside the paren that directly follows `func`. $typeGroup
  ;; is the bracket depth inside a grouped `type ( ... )` declaration, 0
  ;; outside one: at depth 1 each line starts a new type spec, so a line
  ;; break re-arms the type capture for its name.
  ;;
  ;; A name's position, not its case, colors the exported names Go also
  ;; allows there. $sep is 1 right after a `{` or `,`, where a name before
  ;; `:` and a value on its line is a literal key. $case is the brace depth
  ;; plus one at which a `case` clause is open until its `:`, 0 outside one,
  ;; so `case T{A: 1}, B:` keys A but not B. $depth counts braces and
  ;; $structs has a bit per depth that is a struct body. In one, $field is 1
  ;; at the start of a field line and after a field name's `,`, and $isStruct
  ;; is 1 between the `struct` keyword and its `{`. $nest counts parens and
  ;; brackets opened since the last `{`, which hold no field lines.
  (func $hlGo
    (local $c i32)
    (local $c2 i32)
    (local $c3 i32)
    (local $gap i32)
    (local $lhs i32)
    (local $rhs i32)
    (local $p i32)
    (local $kind i32)
    (local $hl i32)
    (local $expect i32)
    (local $member i32)
    (local $recv i32)
    (local $typeGroup i32)
    (local $sep i32)
    (local $case i32)
    (local $isStruct i32)
    (local $depth i32)
    (local $structs i32)
    (local $field i32)
    (local $nest i32)
    (local $fieldName i32)
    (local $group i32)
    (local $wasExpect i32)
    (call $lexEmitLeadingContinuation)
    (block $done
      (loop $next
        (local.set $gap (global.get $ptr))
        (call $scanWhitespace)
        (if (i32.eq (local.get $typeGroup) (i32.const 1))
          (then
            (if
              (i32.lt_u
                (call $scanFindSpecial
                  (local.get $gap)
                  (global.get $ptr)
                  (i32.const 10)
                  (i32.const 0)
                  (i32.const 1))
                (global.get $ptr))
              (then (local.set $expect (i32.const 2))))))
        (if
          (i32.and
            (i32.and
              (i32.and (i32.shr_u (local.get $structs) (local.get $depth)) (i32.const 1))
              (i32.eqz (local.get $nest)))
            (i32.lt_u
              (call $scanFindSpecial
                (local.get $gap)
                (global.get $ptr)
                (i32.const 10)
                (i32.const 0)
                (i32.const 1))
              (global.get $ptr)))
          (then (local.set $field (i32.const 1))))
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
            (call $lexScanIdent)
            (local.set $rhs (global.get $ptr))
            (local.set $kind (call $goWordHl (local.get $lhs) (local.get $rhs)))
            (if (i32.ge_s (local.get $kind) (i32.const 0))
              (then
                (local.set $hl (i32.and (local.get $kind) (i32.const 255)))
                ;; a keyword after a receiver's `)` is a result type, not
                ;; the method name
                (if (i32.eq (local.get $expect) (i32.const 4))
                  (then (local.set $expect (i32.const 0))))
                (local.set $group (i32.shr_u (local.get $kind) (i32.const 8)))
                (local.set $isStruct (i32.eq (local.get $group) (i32.const 5)))
                (if (i32.eq (local.get $group) (i32.const 6))
                  (then (local.set $case (i32.add (local.get $depth) (i32.const 1)))))
                (if
                  (i32.and
                    (i32.ne (local.get $group) (i32.const 0))
                    (i32.lt_u (local.get $group) (i32.const 5)))
                  (then (local.set $expect (local.get $group)))))
              (else
                ;; the byte after the name and its blanks
                (local.set $p (call $goByte (call $lexSkipSpaceAt (local.get $rhs))))
                ;; after a receiver, only a name with its own parameter
                ;; list is the method being defined
                (if
                  (i32.and
                    (i32.eq (local.get $expect) (i32.const 4))
                    (i32.ne (local.get $p) (i32.const "(")))
                  (then (local.set $expect (i32.const 0))))
                (local.set $wasExpect (local.get $expect))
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
                        (if (local.get $member)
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
            ;; a name's position, not its case, makes it a literal key or a
            ;; struct field
            (if
              (i32.and
                (i32.lt_s (local.get $kind) (i32.const 0))
                (i32.eqz (local.get $wasExpect)))
              (then
                (if
                  (i32.and
                    (i32.ne (local.get $case) (i32.add (local.get $depth) (i32.const 1)))
                    (i32.and (local.get $sep) (call $goIsKey (local.get $rhs))))
                  (then (local.set $hl (enum.get $Token.property)))
                  (else
                    (if
                      (i32.and
                        (i32.and
                          (local.get $field)
                          (i32.and
                            (i32.shr_u (local.get $structs) (local.get $depth))
                            (i32.const 1)))
                        (i32.or
                          (i32.or
                            (call $lexIsIdentStart (local.get $p))
                            (i32.eq (local.get $p) (i32.const "*")))
                          (i32.or
                            (i32.and
                              (i32.eq (local.get $p) (i32.const "["))
                              (i32.ne (call $goByte (local.get $rhs)) (i32.const "[")))
                            (i32.eq (local.get $p) (i32.const ",")))))
                      (then
                        (local.set $hl (enum.get $Token.variable))
                        (local.set $fieldName (i32.eq (local.get $p) (i32.const ",")))))))))
            (call $emitTok (local.get $hl) (local.get $lhs) (local.get $rhs))
            (br $tail0)))

        (if
          (i32.or
            (call $lexIsDigit (local.get $c))
            (i32.and (i32.eq (local.get $c) (i32.const ".")) (call $lexIsDigit (local.get $c2))))
          (then
            (call $lexScanHexNumber (i32.const 1))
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
            (if (local.get $typeGroup)
              (then
                (if (i32.or (i32.eq (local.get $c) (i32.const ")"))
                      (i32.or (i32.eq (local.get $c) (i32.const "]"))
                        (i32.eq (local.get $c) (i32.const "}"))))
                  (then
                    (local.set $typeGroup (i32.sub (local.get $typeGroup) (i32.const 1)))
                    ;; the group's own `)` must not leave a capture armed by
                    ;; the line break before it
                    (if (i32.eqz (local.get $typeGroup))
                      (then (local.set $expect (i32.const 0)))))
                  (else (local.set $typeGroup (i32.add (local.get $typeGroup) (i32.const 1)))))))
            (if (i32.eq (local.get $c) (i32.const "("))
              (then
                (if (i32.and (i32.eq (local.get $expect) (i32.const 2)) (i32.eqz (local.get $typeGroup)))
                  (then (local.set $typeGroup (i32.const 1))))
                (local.set $recv (i32.eq (local.get $expect) (i32.const 1)))
                (local.set $expect (i32.const 0))))
            (if (i32.and (i32.eq (local.get $c) (i32.const ")")) (local.get $recv))
              (then
                (local.set $recv (i32.const 0))
                (if (call $lexIsIdentStart (call $goByte (call $lexSkipSpaceAt (global.get $ptr))))
                  (then (local.set $expect (i32.const 4))))))
            (if
              (i32.or
                (i32.eq (local.get $c) (i32.const "{"))
                (i32.eq (local.get $c) (i32.const "}")))
              (then
                (local.set $recv (i32.const 0))
                (local.set $expect (i32.const 0))))
            (if (i32.eq (local.get $c) (i32.const "{"))
              (then
                (local.set $depth (i32.and (i32.add (local.get $depth) (i32.const 1)) (i32.const 31)))
                (local.set $nest (i32.const 0))
                (local.set $structs
                  (i32.or
                    (i32.and
                      (local.get $structs)
                      (i32.xor (i32.shl (i32.const 1) (local.get $depth)) (i32.const -1)))
                    (i32.shl (local.get $isStruct) (local.get $depth))))))
            (if (i32.and (i32.eq (local.get $c) (i32.const "}")) (i32.ne (local.get $depth) (i32.const 0)))
              (then (local.set $depth (i32.sub (local.get $depth) (i32.const 1)))))
            (if (byteset.get "([" (local.get $c))
              (then (local.set $nest (i32.add (local.get $nest) (i32.const 1)))))
            (if (i32.and (byteset.get ")]" (local.get $c)) (local.get $nest))
              (then (local.set $nest (i32.sub (local.get $nest) (i32.const 1)))))
            (br $tail0)))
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
            (local.set $sep (i32.eq (local.get $c) (i32.const ",")))
            (if
              (i32.and
                (i32.eq (local.get $c) (i32.const ":"))
                (i32.eq (local.get $case) (i32.add (local.get $depth) (i32.const 1))))
              (then (local.set $case (i32.const 0))))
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
        (local.set $member (i32.const 0))
        (local.set $sep (i32.eq (local.get $c) (i32.const "{")))
        (local.set $field
          (i32.or
            (local.get $fieldName)
            (i32.and
              (i32.eq (local.get $c) (i32.const "{"))
              (i32.and (i32.shr_u (local.get $structs) (local.get $depth)) (i32.const 1)))))
        (local.set $fieldName (i32.const 0))
        (if (i32.eq (local.get $c) (i32.const "{"))
          (then (local.set $isStruct (i32.const 0))))
        (br $next))))
)
