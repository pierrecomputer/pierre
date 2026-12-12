(module
  (import "../embed.wat")
  (memory-region $mem.tsxWords 544)
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.jsBracketStack 1024)
  (memory-region $mem.jsTokenFlags 144)
  (memory-region $mem.jsTemplateBracketStack 1024)
  (memory-region $mem.jsTemplateFn 1024)

  (import "env" "is_id_start" (func $is_id_start (param $ptr i32) (param $bits i32) (result i32)))
  (import "env" "is_id_continue" (func $is_id_continue (param $ptr i32) (param $bits i32) (result i32)))

  (import "../token.wat")
  (import "@pierre/wat-tools/scan.wat")
  (import "../emitter.wat")
  (import "@pierre/wat-tools/sig.wat")

  ;; $Lex enum - member order is ABI for the keyword
  ;; hash table below, which stores token ids as raw bytes. NOTE: no parens
  ;; inside the enum form, comments included.
  (enum $Lex
    "eof"
    "invalid"
    ;; operators and punctuation. Each operator family lists its longer forms
    ;; right before the plain operator - `XX=`, `XX`, `X=`, `X` - so the
    ;; scanner derives them from the plain kind (see $scanToken). Members the
    ;; lexer compares against sit below 64, where their constants take one
    ;; byte; the unreferenced ones follow
    "ampersand_ampersand_equal" "ampersand_ampersand" "ampersand_equal" "ampersand"
    "asterisk_asterisk_equal" "asterisk_asterisk" "asterisk_equal" "asterisk"
    "at_identifier"
    "backtick"
    "bang_equal_equal" "bang_equal" "bang"
    "colon"
    "comma"
    "comment"
    "dollar_brace"
    "dot"
    "equal_equal_equal" "equal_equal" "function_arrow" "equal"
    "hash_bang"
    "hash_identifier"
    "identifier"
    "l_brace"
    "l_bracket"
    "l_shift_equal" "l_shift" "l_angle_equal" "l_angle"
    "l_paren"
    "minus_minus" "minus_equal" "minus"
    "multiline_comment"
    "nullish_equal" "nullish" "question_mark_dot" "question_mark"
    "number_literal"
    "pipe_pipe_equal" "pipe_pipe" "pipe_equal" "pipe"
    "plus_plus" "plus_equal" "plus"
    "r_brace"
    "r_bracket"
    "r_shift_equal" "r_shift" "r_angle_equal" "r_angle"
    "r_paren"
    "r_unsigned_shift"
    "regexp_literal"
    "semicolon"
    "slash_equal" "slash"
    "spread"
    "string_literal"
    "caret_equal" "caret"
    "percent_equal" "percent"
    "non_null"
    "bigint_literal"
    "r_unsigned_shift_equal"
    "tilde"
    "yield_asterisk"
    ;; keywords and reserved words
    "keyword_break"
    "keyword_case"
    "keyword_catch"
    "keyword_class"
    "keyword_const"
    "keyword_continue"
    "keyword_debugger"
    "keyword_default"
    "keyword_delete"
    "keyword_do"
    "keyword_else"
    "keyword_enum"
    "keyword_export"
    "keyword_extends"
    "keyword_false"
    "keyword_finally"
    "keyword_for"
    "keyword_function"
    "keyword_if"
    "keyword_import"
    "keyword_in"
    "keyword_instanceof"
    "keyword_new"
    "keyword_null"
    "keyword_return"
    "keyword_super"
    "keyword_switch"
    "keyword_this"
    "keyword_throw"
    "keyword_true"
    "keyword_try"
    "keyword_typeof"
    "keyword_var"
    "keyword_void"
    "keyword_while"
    "keyword_with"
    ;; strict mode or ES6
    "keyword_implements"
    "keyword_interface"
    "keyword_let"
    "keyword_package"
    "keyword_private"
    "keyword_protected"
    "keyword_public"
    "keyword_static"
    "keyword_yield"
    ;; contextual identifiers
    "ctxword_as"
    "ctxword_async"
    "ctxword_await"
    "ctxword_from"
    "ctxword_get"
    "ctxword_of"
    "ctxword_set"
    ;; TS
    "ctxword_abstract"
    "ctxword_declare"
    "ctxword_infer"
    "ctxword_is"
    "ctxword_keyof"
    "ctxword_namespace"
    "ctxword_override"
    "ctxword_readonly"
    "ctxword_satisfies"
    "ctxword_type"
    ;; a `:` that closes a conditional expression or conditional type
    "ternary_colon")

  ;; Shared JavaScript state. Feature bit 0 enables TypeScript, bit 1 JSX,
  ;; bit 2 TSRX (see langs/tsrx.wat), and bit 3 Glimmer (see langs/glimmer.wat).
  (global $ecmaFeatures (mut i32) (i32.const 3))
  (global $sourceStart (mut i32) (i32.const $mem.input))
  (global $lhs (mut i32) (i32.const 0))
  (global $rhs (mut i32) (i32.const 0))
  (global $lto (mut i32) (i32.const 0))
  (global $prevLto (mut i32) (i32.const 0))
  (global $nlBefore (mut i32) (i32.const 0))
  (global $braceDepth (mut i32) (i32.const 0))
  ;; The lexer tracks template brace depth; the emitter saves HTML/CSS state.
  ;; Their stacks advance separately because the lexer reads one token ahead.
  (global $jsTemplateLexSp (mut i32) (i32.const 0))
  (global $jsTemplateEmitSp (mut i32) (i32.const 0))
  (global $brkSp (mut i32) (i32.const 0))
  (global $rxCloser (mut i32) (i32.const 0))
  ;; Open ternaries outside every bracket. Inside a bracket, bits 1-7 of its
  ;; bracket-stack byte count them instead (see $ternaryCount).
  (global $ternaryTop (mut i32) (i32.const 0))
  (global $prevTok (mut i32) (i32.const 0)) ;; significant token before the current one
  (global $jsxSp (mut i32) (i32.const 0))   ;; jsx mode stack pointer
  (global $tsxStreaming (mut i32) (i32.const 0))
  (global $tsxStreamMode (mut i32) (i32.const 0))
  (global $tsxStreamNl (mut i32) (i32.const 0))
  (global $tsxStreamExpressionClose (mut i32) (i32.const 0))
  (global $tsxStreamExpressionClosed (mut i32) (i32.const 0))
  (global $tsxStreamExpressionDepth (mut i32) (i32.const 0))

  (func $ecmaHasTypeScript (result i32)
    (i32.ne (i32.and (global.get $ecmaFeatures) (i32.const 1)) (i32.const 0)))

  (func $ecmaHasJsx (result i32)
    (i32.ne (i32.and (global.get $ecmaFeatures) (i32.const 2)) (i32.const 0)))

  (func $ecmaHasTsrx (result i32)
    (i32.ne (i32.and (global.get $ecmaFeatures) (i32.const 4)) (i32.const 0)))

  (func $ecmaHasGlimmer (result i32)
    (i32.ne (i32.and (global.get $ecmaFeatures) (i32.const 8)) (i32.const 0)))

  ;; bracket-kind stack (regexp-vs-division bookkeeping)
  (func $brkPush (param $k i32)
    (if (i32.lt_u (global.get $brkSp) (i32.const 1024))
      (then
        (i32.store8 (i32.add (i32.const $mem.jsBracketStack) (global.get $brkSp)) (local.get $k))))
    (global.set $brkSp (i32.add (global.get $brkSp) (i32.const 1))))
  ;; kind of the innermost open bracket - 1 for a control paren or a block,
  ;; 0 for an object or call - or 0 with none open. The kind is bit 0 of the
  ;; stack byte; bits 1-7 count open ternaries.
  (func $brkTopKind (result i32)
    (if (i32.or (i32.eqz (global.get $brkSp)) (i32.gt_u (global.get $brkSp) (i32.const 1024)))
      (then (return (i32.const 0))))
    (i32.and
      (i32.load8_u
        (i32.add (i32.const $mem.jsBracketStack) (i32.sub (global.get $brkSp) (i32.const 1))))
      (i32.const 1)))
  (func-variant $brkTopKindKey $brkTopKind)
  (func $brkPop
    (global.set $rxCloser (i32.const 0))
    (if (i32.eqz (global.get $brkSp))
      (then (return)))
    (global.set $brkSp (i32.sub (global.get $brkSp) (i32.const 1)))
    (if (i32.lt_u (global.get $brkSp) (i32.const 1024))
      (then
        (global.set $rxCloser
          (i32.and
            (i32.load8_u (i32.add (i32.const $mem.jsBracketStack) (global.get $brkSp)))
            (i32.const 1))))))

  ;; Open ternaries (`?` still waiting for its `:`) at the innermost bracket
  ;; level, so a `:` inside nested brackets or an object literal is not
  ;; mistaken for the one that closes an outer ternary.
  (func $ternaryCount (result i32)
    (if (i32.eqz (global.get $brkSp))
      (then (return (global.get $ternaryTop))))
    (if (i32.gt_u (global.get $brkSp) (i32.const 1024))
      (then (return (i32.const 0))))
    (i32.shr_u
      (i32.load8_u (i32.add (i32.const $mem.jsBracketStack-1) (global.get $brkSp)))
      (i32.const 1)))

  ;; Set the innermost level's open-ternary count, saturating at 127.
  (func $ternarySet (param $n i32)
    (local $at i32)
    (if (i32.gt_u (local.get $n) (i32.const 127))
      (then (local.set $n (i32.const 127))))
    (if (i32.eqz (global.get $brkSp))
      (then
        (global.set $ternaryTop (local.get $n))
        (return)))
    (if (i32.gt_u (global.get $brkSp) (i32.const 1024))
      (then (return)))
    (local.set $at (i32.add (i32.const $mem.jsBracketStack-1) (global.get $brkSp)))
    (i32.store8
      (local.get $at)
      (i32.or
        (i32.and (i32.load8_u (local.get $at)) (i32.const 1))
        (i32.shl (local.get $n) (i32.const 1)))))

  ;; byte at $p, or 0 at/past $end - safe lookahead for multibyte tokens.
  ;; the load itself is always in-bounds (input buffer + 16 bytes of slack).
  (func $tsxByte (param $p i32) (result i32)
    (select (i32.load8_u (local.get $p)) (i32.const 0) (i32.lt_u (local.get $p) (global.get $end))))

  ;; byte length of the UTF-8 character starting with $c (0 = invalid lead)
  (func $utf8Bits (param $c i32) (result i32)
    (if (i32.le_u (i32.sub (local.get $c) (i32.const 194)) (i32.const 50))
      (then (return (i32.clz (i32.shl (i32.xor (local.get $c) (i32.const -1)) (i32.const 24))))))
    (i32.const 0))

  ;; Token flags, one byte per $Lex member.
  (bitset $LexBits $Lex $mem.jsTokenFlags
    ;; can end an expression: a `/` or `<` after one divides/compares
    (exprEnd
      "non_null" "identifier" "number_literal" "bigint_literal" "string_literal" "regexp_literal" "backtick"
      "r_paren" "r_bracket" "r_brace" "keyword_this" "keyword_true" "keyword_false" "keyword_null"
      "keyword_super" "hash_identifier" "at_identifier" "ctxword_as" "ctxword_async"
      "ctxword_await" "ctxword_from" "ctxword_get" "ctxword_of" "ctxword_set" "ctxword_abstract"
      "ctxword_declare" "ctxword_infer" "ctxword_is" "ctxword_keyof" "ctxword_namespace"
      "ctxword_override" "ctxword_readonly" "ctxword_satisfies" "ctxword_type")
    ;; after these a `{` in regexp-allowed position still opens a block
    (braceBlockPrev
      "eof" "semicolon" "l_brace" "r_brace" "r_paren" "function_arrow" "keyword_else" "keyword_do"
      "keyword_try" "keyword_finally" "keyword_static")
    ;; control heads: a `/` after the matching `)` starts a regexp
    (tokCtrlParenPrev "keyword_if" "keyword_while" "keyword_for" "keyword_with")
    ;; comment tokens: excluded from $lto, skipped for $prevTok
    (comment "comment" "multiline_comment" "hash_bang")
    ;; tokens before an identifier that put it in parameter position at the
    ;; top level of a tracked parameter list: `(`, `,`, rest `...`, and the
    ;; TS constructor-property modifiers
    (sigParamPrev
      "l_paren" "comma" "spread" "keyword_public" "keyword_private" "keyword_protected"
      "ctxword_readonly" "ctxword_override")
    ;; the only tokens $sigStep reacts to while no head is pending and no
    ;; parameter list is marked
    (sigIdle
      "l_paren" "r_paren" "keyword_function" "keyword_catch" "identifier" "ctxword_get"
      "ctxword_set")
    ;; tokens after a plain identifier that can complete a contextual word
    ;; the keyword table does not carry (see $ctxIdentHl)
    (ctxIdentNext
      "identifier" "l_brace" "string_literal" "hash_identifier" "keyword_this" "ctxword_as"
      "ctxword_async" "ctxword_await" "ctxword_from" "ctxword_get" "ctxword_set"
      "ctxword_abstract" "ctxword_declare" "ctxword_infer" "ctxword_is" "ctxword_keyof"
      "ctxword_namespace" "ctxword_override" "ctxword_readonly" "ctxword_satisfies"
      "ctxword_type")
    ;; the keywords a TSRX `@` directive head spells (see $tsrxDirectiveKind)
    (tsrxDirective
      "keyword_if" "keyword_for" "keyword_try" "keyword_else" "keyword_case" "keyword_catch"
      "keyword_switch" "keyword_default"))

  ;; keyword perfect-hash table (displacements, descriptors, word records),
  (data (i32.const $mem.tsxWords)
    "\00\01\05\00\2d\0a\2a\00\12\30\00\09\07\18\27\0c\c6\06\8e\06\97\0c\6a\13\ca\08\12\0a\24\0b\74\09"
    "\38\0c\35\07\30\09\fb\0e\07\08\da\14\83\14\27\10\bf\0c\0d\0d\76\04\57\05\6d\10\9e\0a\00\00\60\13"
    "\e5\12\51\0b\39\05\40\11\00\00\0c\0a\03\13\d5\08\69\06\79\0c\82\11\ef\06\61\0e\1e\10\2a\0b\53\0e"
    "\1b\0b\b0\0a\5a\0b\92\08\79\11\18\0a\42\08\ab\08\a4\0c\49\0f\21\05\bb\06\01\0a\14\0d\80\04\3f\04"
    "\30\0e\cf\0a\f3\0e\4c\0c\47\08\b6\08\3c\07\5b\0a\49\62\72\65\61\6b\4a\63\61\73\65\4b\63\61\74\63"
    "\68\4c\63\6c\61\73\73\4d\63\6f\6e\73\74\4e\63\6f\6e\74\69\6e\75\65\4f\64\65\62\75\67\67\65\72\50"
    "\64\65\66\61\75\6c\74\51\64\65\6c\65\74\65\52\64\6f\53\65\6c\73\65\54\65\6e\75\6d\55\65\78\70\6f"
    "\72\74\56\65\78\74\65\6e\64\73\57\66\61\6c\73\65\58\66\69\6e\61\6c\6c\79\59\66\6f\72\5a\66\75\6e"
    "\63\74\69\6f\6e\5b\69\66\5c\69\6d\70\6f\72\74\5d\69\6e\5e\69\6e\73\74\61\6e\63\65\6f\66\5f\6e\65"
    "\77\60\6e\75\6c\6c\61\72\65\74\75\72\6e\62\73\75\70\65\72\63\73\77\69\74\63\68\64\74\68\69\73\65"
    "\74\68\72\6f\77\66\74\72\75\65\67\74\72\79\68\74\79\70\65\6f\66\69\76\61\72\6a\76\6f\69\64\6b\77"
    "\68\69\6c\65\6c\77\69\74\68\6d\69\6d\70\6c\65\6d\65\6e\74\73\6e\69\6e\74\65\72\66\61\63\65\6f\6c"
    "\65\74\70\70\61\63\6b\61\67\65\71\70\72\69\76\61\74\65\72\70\72\6f\74\65\63\74\65\64\73\70\75\62"
    "\6c\69\63\74\73\74\61\74\69\63\75\79\69\65\6c\64\76\61\73\77\61\73\79\6e\63\78\61\77\61\69\74\79"
    "\66\72\6f\6d\7a\67\65\74\7b\6f\66\7c\73\65\74\7d\61\62\73\74\72\61\63\74\7e\64\65\63\6c\61\72\65"
    "\7f\69\6e\66\65\72\80\69\73\81\6b\65\79\6f\66\82\6e\61\6d\65\73\70\61\63\65\85\73\61\74\69\73\66"
    "\69\65\73\86\74\79\70\65\84\72\65\61\64\6f\6e\6c\79\83\6f\76\65\72\72\69\64\65")

  (func $isKeyword (param $start i32) (param $end i32) (result i32)
    (local $len i32)
    (local $h i32)
    (local $entry i32)
    (local $p i32)
    (local.set $len (i32.sub (local.get $end) (local.get $start)))
    (if (i32.gt_u (i32.sub (local.get $len) (i32.const 2)) (i32.const 8))
      (then (return (enum.get $Lex.invalid))))
    ;; hash the first two bytes, last byte, and length
    (local.set $h
      (i32.or
        (i32.or
          (i32.load16_u (local.get $start))
          (i32.shl (i32.load8_u (i32.sub (local.get $end) (i32.const 1))) (i32.const 16)))
        (i32.shl (local.get $len) (i32.const 24))))
    (local.set $h
      (i32.mul
        (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16)))
        (i32.const 0xe51fac89)))
    (local.set $h (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 24))))
    ;; table+0: displacement; table+16: u16 descriptors
    (local.set $entry
      (i32.load16_u offset=16
        (i32.add
          (i32.const $mem.tsxWords)
          (i32.shl
            (i32.and
              (i32.add
                (i32.and (i32.shr_u (local.get $h) (i32.const 4)) (i32.const 63))
                (i32.load8_u
                  (i32.add (i32.const $mem.tsxWords) (i32.and (local.get $h) (i32.const 15)))))
              (i32.const 63))
            (i32.const 1)))))
    (if (i32.eqz (local.get $entry))
      (then (return (enum.get $Lex.invalid))))
    (if (i32.ne (local.get $len) (i32.shr_u (local.get $entry) (i32.const 9)))
      (then (return (enum.get $Lex.invalid))))
    ;; records start at table+144: token u8 + exact word; offsets biased by one
    (local.set $p
      (i32.add (i32.const $mem.tsxWords+143) (i32.and (local.get $entry) (i32.const 511))))
    ;; Shift away loaded bytes beyond the word before testing the difference.
    (if (i32.le_u (local.get $len) (i32.const 8))
      (then
        (if
          (i64.ne
            (i64.shl
              (i64.xor (i64.load (local.get $start)) (i64.load offset=1 (local.get $p)))
              (i64.extend_i32_u (i32.shl (i32.sub (i32.const 8) (local.get $len)) (i32.const 3))))
            (i64.const 0))
          (then (return (enum.get $Lex.invalid)))))
      (else
        (if (i64.ne (i64.load (local.get $start)) (i64.load offset=1 (local.get $p)))
          (then (return (enum.get $Lex.invalid))))
        (if
          (i32.shl
            (i32.xor
              (i32.load16_u offset=8 (local.get $start))
              (i32.load16_u offset=9 (local.get $p)))
            (i32.shl (i32.sub (i32.const 12) (local.get $len)) (i32.const 3)))
          (then (return (enum.get $Lex.invalid))))))
    (i32.load8_u (local.get $p)))

  ;; consume identifier-continuation characters from $ptr, 16 bytes per step.
  ;; wide loads may pass $end (the buffer always extends, and the NUL sentinel
  ;; at $eof is never an identifier byte, so the scan terminates); the cursor is
  ;; clamped back to $end before returning.
  (func $scanIdentTail
    (local $c i32)
    (local $bits i32)
    (local $mask i32)
    (local $w v128)
    (local $b v128)
    (local $pass v128)
    (block $done
      (loop $outer
        (block $slow
          (loop $wide
            (local.set $w (v128.load (global.get $ptr)))
            (local.set $b (v128.or (local.get $w) (i8x16.splat (i32.const 32))))
            (local.set $pass
              (v128.or
                (i8x16.le_u
                  (i8x16.sub (local.get $b) (i8x16.splat (i32.const "a")))
                  (i8x16.splat (i32.const 25)))
                (v128.or
                  (i8x16.le_u
                    (i8x16.sub (local.get $w) (i8x16.splat (i32.const "0")))
                    (i8x16.splat (i32.const 9)))
                  (v128.or
                    (i8x16.eq (local.get $w) (i8x16.splat (i32.const "_")))
                    (i8x16.eq (local.get $w) (i8x16.splat (i32.const "$")))))))
            (local.set $mask (i32.xor (i8x16.bitmask (local.get $pass)) (i32.const 65535)))
            (if (i32.eqz (local.get $mask))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 16)))
                (br $wide)))
            (global.set $ptr (i32.add (global.get $ptr) (i32.ctz (local.get $mask))))
            (br $slow)))
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        ;; non-ASCII identifier-continuation character?
        (br_if $done (i32.lt_u (local.get $c) (i32.const 128)))
        (local.set $bits (call $utf8Bits (local.get $c)))
        (br_if $done (i32.eqz (local.get $bits)))
        (br_if $done (i32.eqz (call $is_id_continue (global.get $ptr) (local.get $bits))))
        (global.set $ptr (i32.add (global.get $ptr) (local.get $bits)))
        (br $outer)))
    (if (i32.gt_u (global.get $ptr) (global.get $end))
      (then (global.set $ptr (global.get $end)))))

  ;; numeric tail; the first digit or leading dot is already consumed
  (func $scanNumber (param $seenDot i32) (result i32)
    (local $c i32)
    (local $prevC i32)
    (local $hex i32)
    ;; 0x / 0X prefix: `e` is a digit there, never an exponent
    (local.set $hex
      (i32.and
        (i32.eq (i32.load8_u (global.get $lhs)) (i32.const "0"))
        (i32.eq
          (i32.or (call $tsxByte (i32.add (global.get $lhs) (i32.const 1))) (i32.const 32))
          (i32.const "x"))))
    (block $done
      (loop $l
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (block $consume
          (br_if $consume (i32.le_u (i32.sub (local.get $c) (i32.const "0")) (i32.const 9)))
          (if
            (i32.le_u
              (i32.sub (i32.or (local.get $c) (i32.const 32)) (i32.const "a"))
              (i32.const 25))
            (then
              (local.set $seenDot (i32.const 1))
              (br $consume)))
          (br_if $consume (i32.eq (local.get $c) (i32.const "_")))
          ;; +/- directly after a decimal exponent e/E
          (if
            (i32.and
              (i32.or
                (i32.eq (local.get $c) (i32.const "+"))
                (i32.eq (local.get $c) (i32.const "-")))
              (i32.and
                (i32.eqz (local.get $hex))
                (i32.eq (i32.or (local.get $prevC) (i32.const 32)) (i32.const "e"))))
            (then (br $consume)))
          ;; a single `.`, so `1..toString` lexes as `1.` `.` `toString`
          (if (i32.and (i32.eq (local.get $c) (i32.const ".")) (i32.eqz (local.get $seenDot)))
            (then
              (local.set $seenDot (i32.const 1))
              (br $consume)))
          (br $done))
        (local.set $prevC (local.get $c))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (br $l)))
    (enum.get $Lex.number_literal))

  ;; quoted string body; $ptr is just past the opening quote or at the start of
  ;; a resumed chunk. $end-clamped 16-byte scan.
  (func $scanStringBody (param $quote i32) (result i32)
    (local $c i32)
    (block $bail
      (loop $l
        ;; hop to the next quote, backslash, or line break, 16 bytes per step
        (global.set $ptr
          (call $scanFindSpecial
            (global.get $ptr)
            (global.get $end)
            (local.get $quote)
            (i32.const 1)
            (i32.const 1)))
        (br_if $bail (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (if (i32.eq (local.get $c) (local.get $quote))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (return (enum.get $Lex.string_literal))))
        ;; a raw line break: unterminated, left unconsumed
        (if (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13)))
          (then
            ;; past a `\` line continuation it stays a string literal, as when a
            ;; line-fed chunk ends after the continuation
            (br_if $bail
              (i32.ge_u
                (call $lexFindEither (global.get $lhs) (i32.const 10) (i32.const 13))
                (global.get $ptr)))
            (return (enum.get $Lex.string_literal))))
        ;; backslash escape: two bytes, `\ CR LF` line continuation three
        (if
          (i32.and
            (i32.eq (call $tsxByte (i32.add (global.get $ptr) (i32.const 1))) (i32.const 13))
            (i32.eq (call $tsxByte (i32.add (global.get $ptr) (i32.const 2))) (i32.const 10)))
          (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
        (if (i32.gt_u (global.get $ptr) (global.get $end))
          (then (global.set $ptr (global.get $end))))
        (br $l)))
    (enum.get $Lex.invalid))

  (func $scanString (param $quote i32) (result i32)
    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
    (call $scanStringBody (local.get $quote)))

  ;; template characters; $ptr is just past the opening ` or the resuming }.
  ;; returns backtick for a complete/tail part, dollar_brace when a `${`
  ;; substitution opens, invalid when $end cuts the template short.
  (func $scanTemplateBody (result i32)
    (local $c i32)
    (block $bail
      (loop $l
        (global.set $ptr
          (call $scanFind3 (global.get $ptr) (i32.const "`") (i32.const "$") (i32.const 92)))
        (br_if $bail (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (if (i32.eq (local.get $c) (i32.const "`"))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (return (enum.get $Lex.backtick))))
        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const "$"))
            (i32.eq (call $tsxByte (i32.add (global.get $ptr) (i32.const 1))) (i32.const "{")))
          (then
            (if (i32.ge_u (global.get $jsTemplateLexSp) (i32.const 256))
              (then
                ;; template stack full: treat the `${` as plain characters
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
                (br $l)))
            (i32.store
              (i32.add
                (i32.const $mem.jsTemplateBracketStack)
                (i32.shl (global.get $jsTemplateLexSp) (i32.const 2)))
              (global.get $braceDepth))
            (global.set $jsTemplateLexSp (i32.add (global.get $jsTemplateLexSp) (i32.const 1)))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
            (return (enum.get $Lex.dollar_brace))))
        (if (i32.eq (local.get $c) (i32.const 92))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
            (if (i32.gt_u (global.get $ptr) (global.get $end))
              (then (global.set $ptr (global.get $end))))
            (br $l)))
        ;; a bare `$`
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (br $l)))
    (enum.get $Lex.invalid))

  (func $scanRegexp (result i32)
    (local $c i32)
    (local $inClass i32)
    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
    (block $bail
      (block $flags
        (loop $l
          (br_if $bail (i32.ge_u (global.get $ptr) (global.get $end)))
          (local.set $c (i32.load8_u (global.get $ptr)))
          ;; a raw line break: unterminated, left unconsumed
          (br_if $bail
            (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13))))
          (if (i32.eq (local.get $c) (i32.const 92))
            (then
              (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
              ;; a backslash cannot escape a line break: unterminated
              (local.set $c (call $tsxByte (global.get $ptr)))
              (br_if $bail
                (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13))))
              (if (i32.lt_u (global.get $ptr) (global.get $end))
                (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))
              (br $l)))
          (if (i32.le_u (i32.sub (local.get $c) (i32.const "[")) (i32.const 2))
            (then (local.set $inClass (i32.eq (local.get $c) (i32.const "[")))))
          (if (i32.and (i32.eq (local.get $c) (i32.const "/")) (i32.eqz (local.get $inClass)))
            (then
              (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
              (br $flags)))
          (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
          (br $l)))
      ;; flags
      (block $fDone
        (loop $f
          (br_if $fDone (i32.ge_u (global.get $ptr) (global.get $end)))
          (br_if $fDone
            (i32.gt_u
              (i32.sub (i32.or (i32.load8_u (global.get $ptr)) (i32.const 32)) (i32.const "a"))
              (i32.const 25)))
          (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
          (br $f)))
      (return (enum.get $Lex.regexp_literal)))
    (enum.get $Lex.invalid))

  ;; whether `/` after token $t starts a regexp (1) or divides (0)
  (func $rxAllowedAfter (param $t i32) (result i32)
    ;; a `/` on a new line after the module specifier of an import/export
    ;; declaration: the statement is complete, so it starts a regexp
    (if (i32.eq (local.get $t) (enum.get $Lex.string_literal))
      (then (return (i32.and (global.get $nlBefore) (call $afterModuleSpecifier)))))
    ;; `if (a) /re/` is a regexp, `f(a) / 2` a division; `{ } /re/` closes a
    ;; block, `x = {} / 2` an object - the bracket-kind stack recorded which
    (if (i32.eq (local.get $t) (enum.get $Lex.r_paren))
      (then (return (global.get $rxCloser))))
    (if (i32.eq (local.get $t) (enum.get $Lex.r_brace))
      (then (return (global.get $rxCloser))))
    ;; contextual keywords are plain identifiers, except the two operators
    (if
      (i32.le_u
        (i32.sub (local.get $t) (enum.get $Lex.ctxword_as))
        (i32.sub (enum.get $Lex.ctxword_type) (enum.get $Lex.ctxword_as)))
      (then
        (return
          (i32.or
            (i32.eq (local.get $t) (enum.get $Lex.ctxword_await))
            (i32.and
              (i32.eq (local.get $t) (enum.get $Lex.ctxword_of))
              (i32.and
                (call $brkTopKind)
                (i32.ne (bitset.get $LexBits.exprEnd (global.get $prevLto)) (i32.const 0))))))))
    (if (i32.eq (local.get $t) (enum.get $Lex.at_identifier))
      (then (return (i32.const 1))))
    (if (bitset.get $LexBits.exprEnd (local.get $t))
      (then (return (i32.const 0))))
    (if
      (i32.or
        (i32.eq (local.get $t) (enum.get $Lex.plus_plus))
        (i32.eq (local.get $t) (enum.get $Lex.minus_minus)))
      (then (return (i32.const 0))))
    (i32.const 1))

  (func $jsLineEnd
    (loop $next
      (global.set $ptr
        (call $scanFindSpecial (global.get $ptr) (global.get $end) (i32.const 226) (i32.const 0) (i32.const 1)))
      (if (i32.gt_u (i32.add (global.get $ptr) (i32.const 3)) (global.get $end)) (then (return)))
      (if (i32.ne (i32.load8_u (global.get $ptr)) (i32.const 226)) (then (return)))
      (if (i32.eq (i32.and (i32.load (global.get $ptr)) (i32.const 0x00feffff)) (i32.const 0x00a880e2))
        (then (return)))
      (global.set $ptr (i32.add (global.get $ptr) (i32.const 3)))
      (br $next)))

  (func $regexpAllowed (result i32)
    (call $rxAllowedAfter (global.get $lto)))

  ;; can a `<` after token $t open a JSX element? same operand-position logic
  ;; as the regexp choice, minus the module-specifier corner
  (func $jsxCanStart (param $t i32) (result i32)
    (if (i32.eq (local.get $t) (enum.get $Lex.string_literal))
      (then (return (i32.const 0))))
    ;; An optional method's `?` introduces type parameters, not JSX. Beyond
    ;; the tracked bracket depth the count is unknown, so assume a ternary.
    (if (i32.eq (local.get $t) (enum.get $Lex.question_mark))
      (then
        (if (i32.and
              (i32.eqz (call $ternaryCount))
              (i32.le_u (global.get $brkSp) (i32.const 1024)))
          (then (return (i32.const 0))))))
    (call $rxAllowedAfter (local.get $t)))

  ;; is the string literal in $lto the module specifier of an import/export?
  (func $afterModuleSpecifier (result i32)
    (local $t i32)
    (local.set $t (global.get $prevLto))
    (i32.or
      (i32.eq (local.get $t) (enum.get $Lex.ctxword_from))
      (i32.or
        (i32.eq (local.get $t) (enum.get $Lex.keyword_import))
        (i32.eq (local.get $t) (enum.get $Lex.keyword_export)))))

  ;; `(` right after if/while/for/with opens a control-flow head
  (func $parenIsCtrl (result i32)
    (i32.ne (bitset.get $LexBits.tokCtrlParenPrev (global.get $lto)) (i32.const 0)))

  ;; does the `{` about to be scanned open a block (1) or an object (0)?
  (func $braceIsBlock (result i32)
    (if (i32.eqz (call $regexpAllowed))
      (then (return (i32.const 1))))
    (i32.ne (bitset.get $LexBits.braceBlockPrev (global.get $lto)) (i32.const 0)))

  (func $scanToken (result i32)
    (local $c i32)
    (local $c2 i32)
    (local $bits i32)
    (local $kw i32)
    (local $take i32)
    (local $after i32) ;; first non-blank byte after a `?` on its line
    (global.set $nlBefore (i32.const 0))
    (if (global.get $tsxStreaming)
      (then
        (global.set $nlBefore (global.get $tsxStreamNl))
        (global.set $tsxStreamNl (i32.const 0))))
    ;; skip whitespace (ASCII + NBSP, LS, PS, BOM), bounded by $end
    (block $wsDone
      (loop $ws
        (br_if $wsDone (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        ;; fast path: printable ASCII except space is never whitespace
        (br_if $wsDone (i32.le_u (i32.sub (local.get $c) (i32.const 33)) (i32.const 93)))
        (if
          (i32.or
            (i32.eq (local.get $c) (i32.const 32))
            (i32.le_u (i32.sub (local.get $c) (i32.const 9)) (i32.const 4)))
          (then
            (if
              (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13)))
              (then (global.set $nlBefore (i32.const 1))))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            ;; indentation: skip 8 spaces at a time, clamped to $end
            (block $wideDone
              (loop $wide
                (br_if $wideDone
                  (i32.gt_u (i32.add (global.get $ptr) (i32.const 8)) (global.get $end)))
                (br_if $wideDone
                  (i64.ne (i64.load (global.get $ptr)) (i64.const 0x2020202020202020)))
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 8)))
                (br $wide)))
            (br $ws)))
        ;; U+00A0 no-break space
        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const 194))
            (i32.eq (call $tsxByte (i32.add (global.get $ptr) (i32.const 1))) (i32.const 160)))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
            (br $ws)))
        ;; U+2028 / U+2029 line separators
        (if
          (i32.and
            (i32.eq
              (i32.and (i32.load (global.get $ptr)) (i32.const 0x00feffff))
              (i32.const 0x00a880e2))
            (i32.le_u (i32.add (global.get $ptr) (i32.const 3)) (global.get $end)))
          (then
            (global.set $nlBefore (i32.const 1))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 3)))
            (br $ws)))
        ;; U+FEFF byte order mark
        (if
          (i32.and
            (i32.eq
              (i32.and (i32.load (global.get $ptr)) (i32.const 0x00ffffff))
              (i32.const 0x00bfbbef))
            (i32.le_u (i32.add (global.get $ptr) (i32.const 3)) (global.get $end)))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 3)))
            (br $ws)))))
    (global.set $lhs (global.get $ptr))
    (if (i32.ge_u (global.get $ptr) (global.get $end))
      (then
        (if (global.get $tsxStreaming)
          (then (global.set $tsxStreamNl (global.get $nlBefore))))
        (return (enum.get $Lex.eof))))
    (local.set $c (i32.load8_u (global.get $ptr)))

    ;; identifier / keyword
    (if
      (i32.or
        (i32.le_u (i32.sub (i32.or (local.get $c) (i32.const 32)) (i32.const "a")) (i32.const 25))
        (i32.or (i32.eq (local.get $c) (i32.const "_")) (i32.eq (local.get $c) (i32.const "$"))))
      (then
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (call $scanIdentTail)
        ;; after `.` / `?.` an IdentifierName is never a keyword
        (if
          (i32.or
            (i32.eq (global.get $lto) (enum.get $Lex.dot))
            (i32.eq (global.get $lto) (enum.get $Lex.question_mark_dot)))
          (then (return (enum.get $Lex.identifier))))
        (if
          (i32.eq
            (local.tee $kw (call $isKeyword (global.get $lhs) (global.get $ptr)))
            (enum.get $Lex.invalid))
          (then
            ;; TSRX declaration words live outside the keyword table
            (if (call $ecmaHasTsrx)
              (then (return (call $tsrxWordKind (global.get $lhs) (global.get $ptr)))))
            (return (enum.get $Lex.identifier))))
        (if
          (i32.and
            (i32.eqz (call $ecmaHasTypeScript))
            (i32.ge_u (local.get $kw) (enum.get $Lex.ctxword_abstract)))
          (then (return (enum.get $Lex.identifier))))
        ;; a reserved word as a key is a name; a switch keeps its `default:`
        (local.set $c (call $tsxByte (global.get $ptr)))
        (if (i32.eq (local.get $c) (i32.const "?"))
          (then (local.set $c (call $tsxByte (i32.add (global.get $ptr) (i32.const 1))))))
        (if (i32.eq (local.get $c) (i32.const ":"))
          (then
            (if
              (i32.and
                (i32.or
                  (i32.or
                    (i32.eq (global.get $lto) (enum.get $Lex.l_brace))
                    (i32.eq (global.get $lto) (enum.get $Lex.comma)))
                  (i32.and
                    (i32.eq (global.get $lto) (enum.get $Lex.semicolon))
                    (call $ecmaHasTypeScript)))
                (i32.or
                  (i32.ne (local.get $kw) (enum.get $Lex.keyword_default))
                  (i32.eqz (call $brkTopKindKey))))
              (then (return (enum.get $Lex.identifier))))))
        (return (local.get $kw))))

    ;; number
    (if (i32.le_u (i32.sub (local.get $c) (i32.const "0")) (i32.const 9))
      (then
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (return (call $scanNumber (i32.const 0)))))

    (local.set $c2 (call $tsxByte (i32.add (global.get $ptr) (i32.const 1))))

    ;; punctuation leaves through one common epilogue: the branch result packs
    ;; token kind above the low three-bit byte length. An operator family
    ;; instead branches to $family with its plain operator's kind in the same
    ;; place and, in the low bits, which longer forms exist - 1 `X=`, 2 `XX`,
    ;; 4 `XX=` - whose kinds the $Lex order puts right before the plain one
    (block $takeDone
      (result i32)
      (local.set $take
        (block $family
          (result i32)
      (byte-switch (local.get $c)
        (case "("
          (call $brkPush (call $parenIsCtrl))
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.l_paren) (i32.const 3)) (i32.const 1))))
        (case ")" "]"
          (call $brkPop)
          (br $takeDone
            (select
              (i32.or (i32.shl (enum.get $Lex.r_paren) (i32.const 3)) (i32.const 1))
              (i32.or (i32.shl (enum.get $Lex.r_bracket) (i32.const 3)) (i32.const 1))
              (i32.eq (local.get $c) (i32.const ")")))))
        (case "."
          (if
            (i32.and
              (i32.eq (local.get $c2) (i32.const "."))
              (i32.eq (call $tsxByte (i32.add (global.get $ptr) (i32.const 2))) (i32.const ".")))
            (then
              (br $takeDone (i32.or (i32.shl (enum.get $Lex.spread) (i32.const 3)) (i32.const 3)))))
          (if (i32.le_u (i32.sub (local.get $c2) (i32.const "0")) (i32.const 9))
            (then
              (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
              (return (call $scanNumber (i32.const 1)))))
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.dot) (i32.const 3)) (i32.const 1))))
        (case ";"
          ;; a statement end drops any `?` left without its `:`
          (call $ternarySet (i32.const 0))
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.semicolon) (i32.const 3)) (i32.const 1))))
        (case ","
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.comma) (i32.const 3)) (i32.const 1))))
        (case ":"
          ;; the innermost open ternary, if any, closes here
          (if (local.tee $kw (call $ternaryCount))
            (then
              (call $ternarySet (i32.sub (local.get $kw) (i32.const 1)))
              (br $takeDone
                (i32.or (i32.shl (enum.get $Lex.ternary_colon) (i32.const 3)) (i32.const 1)))))
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.colon) (i32.const 3)) (i32.const 1))))
        (case "{"
          (call $brkPush (call $braceIsBlock))
          (global.set $braceDepth (i32.add (global.get $braceDepth) (i32.const 1)))
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.l_brace) (i32.const 3)) (i32.const 1))))
        (case "}"
          ;; does this `}` resume a template literal?
          (if
            (i32.and
              (i32.gt_u (global.get $jsTemplateLexSp) (i32.const 0))
              (i32.eq
                (global.get $braceDepth)
                (i32.load
                  (i32.add
                    (i32.const $mem.jsTemplateBracketStack)
                    (i32.shl
                      (i32.sub (global.get $jsTemplateLexSp) (i32.const 1))
                      (i32.const 2))))))
            (then
              (global.set $jsTemplateLexSp (i32.sub (global.get $jsTemplateLexSp) (i32.const 1)))
              (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
              (return (call $scanTemplateBody))))
          (call $brkPop)
          (global.set $braceDepth (i32.sub (global.get $braceDepth) (i32.const 1)))
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.r_brace) (i32.const 3)) (i32.const 1))))
        (case "="
          (if (i32.eq (local.get $c2) (i32.const ">"))
            (then
              (br $takeDone
                (i32.or (i32.shl (enum.get $Lex.function_arrow) (i32.const 3)) (i32.const 2)))))
          (br $family (i32.or (i32.shl (enum.get $Lex.equal) (i32.const 3)) (i32.const 6))))
        (case "/"
          (if (i32.eq (local.get $c2) (i32.const "/"))
            (then
              (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
              (call $jsLineEnd)
              (return (enum.get $Lex.comment))))
          (if (i32.eq (local.get $c2) (i32.const "*"))
            (then
              (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
              (call $scanBlockCommentEnd)
              (return (enum.get $Lex.multiline_comment))))
          (if (call $regexpAllowed)
            (then (return (call $scanRegexp))))
          (br $family (i32.or (i32.shl (enum.get $Lex.slash) (i32.const 3)) (i32.const 1))))
        (case "&"
          (br $family (i32.or (i32.shl (enum.get $Lex.ampersand) (i32.const 3)) (i32.const 7))))
        (case "!"
          (if (i32.eq (local.get $c2) (i32.const "="))
            (then
              (if (i32.eq (call $tsxByte (i32.add (global.get $ptr) (i32.const 2))) (i32.const "="))
                (then
                  (br $takeDone
                    (i32.or
                      (i32.shl (enum.get $Lex.bang_equal_equal) (i32.const 3))
                      (i32.const 3)))))
              (br $takeDone
                (i32.or (i32.shl (enum.get $Lex.bang_equal) (i32.const 3)) (i32.const 2)))))
          (if (i32.and (call $ecmaHasTypeScript) (i32.eqz (global.get $nlBefore)))
            (then
              (if (i32.eqz (call $regexpAllowed))
                (then (br $takeDone (i32.or (i32.shl (enum.get $Lex.non_null) (i32.const 3)) (i32.const 1)))))))
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.bang) (i32.const 3)) (i32.const 1))))
        (case "|"
          (br $family (i32.or (i32.shl (enum.get $Lex.pipe) (i32.const 3)) (i32.const 7))))
        (case "?"
          ;; `?.3` is ternary + number, not optional chaining: it takes the
          ;; lone `?` path below
          (if (i32.eq (local.get $c2) (i32.const "."))
            (then
              (if
                (i32.gt_u
                  (i32.sub
                    (call $tsxByte (i32.add (global.get $ptr) (i32.const 2)))
                    (i32.const "0"))
                  (i32.const 9))
                (then
                  (br $takeDone
                    (i32.or (i32.shl (enum.get $Lex.question_mark_dot) (i32.const 3)) (i32.const 2)))))))
          ;; A lone `?` opens a ternary unless it marks an optional member or
          ;; parameter: the same line then continues with `:`, `)`, `,`, `=`,
          ;; `;`, `]`, or `}`, or in TypeScript a `(` or `<` follows with no
          ;; space, as in `m?()` and `m?<T>()`. `??` and `??=` are not
          ;; ternaries.
          (if (i32.ne (local.get $c2) (i32.const "?"))
            (then
              (if (i32.eqz
                    (i32.and
                      (call $ecmaHasTypeScript)
                      (i32.or
                        (i32.eq (local.get $c2) (i32.const "("))
                        (i32.eq (local.get $c2) (i32.const "<")))))
                (then
                  (local.set $after
                    (call $tsxByte (call $lexSkipSpaceAt (i32.add (global.get $ptr) (i32.const 1)))))
                  (if (i32.eqz (byteset.get ":),=;]}" (local.get $after)))
                    (then (call $ternarySet (i32.add (call $ternaryCount) (i32.const 1)))))))))
          (br $family (i32.or (i32.shl (enum.get $Lex.question_mark) (i32.const 3)) (i32.const 6))))
        (case "["
          (call $brkPush (i32.const 0))
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.l_bracket) (i32.const 3)) (i32.const 1))))
        (case 34
          (return (call $scanString (i32.const 34))))
        (case 39
          (return (call $scanString (i32.const 39))))
        (case "<"
          ;; a TSRX `<script>` body ends at `</script`: report it as eof so
          ;; the pipeline emits the close tag before the input end
          (if (call $ecmaHasTsrx)
            (then
              (if
                (i32.and
                  (i32.eq (call $jsxTopMode) (i32.const 5))
                  (call $tsrxRawClose (global.get $ptr) (i32.const 1)))
                (then (return (enum.get $Lex.eof))))))
          (br $family (i32.or (i32.shl (enum.get $Lex.l_angle) (i32.const 3)) (i32.const 7))))
        (case ">"
          (if (i32.eq (local.get $c2) (i32.const ">"))
            (then
              (if (i32.eq (call $tsxByte (i32.add (global.get $ptr) (i32.const 2))) (i32.const ">"))
                (then
                  (if
                    (i32.eq
                      (call $tsxByte (i32.add (global.get $ptr) (i32.const 3)))
                      (i32.const "="))
                    (then
                      (br $takeDone
                        (i32.or
                          (i32.shl (enum.get $Lex.r_unsigned_shift_equal) (i32.const 3))
                          (i32.const 4)))))
                  (br $takeDone
                    (i32.or
                      (i32.shl (enum.get $Lex.r_unsigned_shift) (i32.const 3))
                      (i32.const 3)))))))
          (br $family (i32.or (i32.shl (enum.get $Lex.r_angle) (i32.const 3)) (i32.const 7))))
        (case "+"
          (br $family (i32.or (i32.shl (enum.get $Lex.plus) (i32.const 3)) (i32.const 3))))
        (case "-"
          (br $family (i32.or (i32.shl (enum.get $Lex.minus) (i32.const 3)) (i32.const 3))))
        (case "*"
          (br $family (i32.or (i32.shl (enum.get $Lex.asterisk) (i32.const 3)) (i32.const 7))))
        (case "%"
          (br $family (i32.or (i32.shl (enum.get $Lex.percent) (i32.const 3)) (i32.const 1))))
        (case "^"
          (br $family (i32.or (i32.shl (enum.get $Lex.caret) (i32.const 3)) (i32.const 1))))
        (case "~"
          (br $takeDone (i32.or (i32.shl (enum.get $Lex.tilde) (i32.const 3)) (i32.const 1))))
        (case "`"
          (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
          (return (call $scanTemplateBody)))
        (case "@"
          ;; TSRX `@{` opens a statement container: one two-byte l_brace
          ;; token, a block for the bracket stack
          (if (i32.and (call $ecmaHasTsrx) (i32.eq (local.get $c2) (i32.const "{")))
            (then
              (call $brkPush (i32.const 1))
              (global.set $braceDepth (i32.add (global.get $braceDepth) (i32.const 1)))
              (br $takeDone
                (i32.or (i32.shl (enum.get $Lex.l_brace) (i32.const 3)) (i32.const 2)))))
          (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
          (call $scanIdentTail)
          ;; TSRX `@if` and the other directive heads act as the keyword they
          ;; name, `@` included; other `@words` stay decorators
          (if (call $ecmaHasTsrx)
            (then
              (local.set $kw
                (call $tsrxDirectiveKind
                  (i32.add (global.get $lhs) (i32.const 1))
                  (global.get $ptr)))
              (if (i32.ne (local.get $kw) (enum.get $Lex.invalid))
                (then (return (local.get $kw))))))
          (return (enum.get $Lex.at_identifier)))
        (case "#"
          ;; #! shebang, only at the very beginning of the scan
          (if
            (i32.and
              (i32.eq (global.get $ptr) (global.get $sourceStart))
              (i32.eq (local.get $c2) (i32.const "!")))
            (then
              (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
              (call $jsLineEnd)
              (return (enum.get $Lex.hash_bang))))
          (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
          (call $scanIdentTail)
          (return (enum.get $Lex.hash_identifier))))
      ;; non-ASCII identifier start
      (if (i32.ge_u (local.get $c) (i32.const 128))
        (then
          (local.set $bits (call $utf8Bits (local.get $c)))
          (if
            (i32.and
              (i32.ne (local.get $bits) (i32.const 0))
              (call $is_id_start (global.get $ptr) (local.get $bits)))
            (then
              (global.set $ptr (i32.add (global.get $ptr) (local.get $bits)))
              (call $scanIdentTail)
              (return (enum.get $Lex.identifier))))
          ;; unrecognized: consume the whole (possibly multibyte) character so the
          ;; scan always advances and never splits a code point across tokens
          (global.set $ptr
            (i32.add (global.get $ptr) (select (local.get $bits) (i32.const 1) (local.get $bits))))
          (if (i32.gt_u (global.get $ptr) (global.get $end))
            (then (global.set $ptr (global.get $end))))
          (return (enum.get $Lex.invalid))))
      ;; unrecognized ASCII byte: consume it
      (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
      (return (enum.get $Lex.invalid))))
      ;; the operator family tail: `XX=`, `XX`, `X=`, or the plain `X`
      (local.set $kw (i32.and (local.get $take) (i32.const -8)))
      (if (i32.eq (local.get $c2) (local.get $c))
        (then
          (if (i32.and (local.get $take) (i32.const 2))
            (then
              (if (i32.and (local.get $take) (i32.const 4))
                (then
                  (if (i32.eq (call $tsxByte (i32.add (global.get $ptr) (i32.const 2))) (i32.const "="))
                    (then (br $takeDone (i32.sub (local.get $kw) (i32.const 21)))))))
              (br $takeDone (i32.sub (local.get $kw) (i32.const 14)))))))
      (if (i32.and (i32.and (local.get $take) (i32.const 1)) (i32.eq (local.get $c2) (i32.const "=")))
        (then (br $takeDone (i32.sub (local.get $kw) (i32.const 6)))))
      (i32.or (local.get $kw) (i32.const 1)))
    (local.set $take)
    (global.set $ptr (i32.add (global.get $ptr) (i32.and (local.get $take) (i32.const 7))))
    (i32.shr_u (local.get $take) (i32.const 3)))

  ;; read the next token; its byte range is [$lhs, $rhs). comments do not
  ;; update $lto so the regexp/division decision sees through them.
  (func $nextToken (result i32)
    (local $t i32)
    (local $c i32)
    (local.set $t (call $scanToken))
    (global.set $rhs (global.get $ptr))
    (if (i32.eq (global.get $ptr) (global.get $end))
      (then
        (if (i32.eq (local.get $t) (enum.get $Lex.invalid))
          (then
            ;; a cut template (from its backtick or a resuming `}`) or string
            (local.set $c (i32.load8_u (global.get $lhs)))
            (if (global.get $tsxStreaming)
              (then
                (global.set $tsxStreamMode
                  (select
                    (i32.const 1)
                    (select
                      (i32.const 4)
                      (select (i32.const 5) (global.get $tsxStreamMode) (i32.eq (local.get $c) (i32.const 39)))
                      (i32.eq (local.get $c) (i32.const 34)))
                    (i32.or (i32.eq (local.get $c) (i32.const "`")) (i32.eq (local.get $c) (i32.const "}")))))))
            ;; a quoted string cut by $end is a string literal, so `from` before
            ;; it reads the same whether a chunk or the input ends there
            (if (i32.or (i32.eq (local.get $c) (i32.const 34)) (i32.eq (local.get $c) (i32.const 39)))
              (then (local.set $t (enum.get $Lex.string_literal))))))
        (if (i32.and (global.get $tsxStreaming) (i32.eq (local.get $t) (enum.get $Lex.multiline_comment)))
          (then
            (if (call $blockCommentOpen (global.get $lhs) (global.get $rhs))
              (then
                (global.set $tsxStreamMode
                  (select
                    (i32.const 3)
                    (i32.const 2)
                    (call $isDocComment (global.get $lhs) (global.get $rhs))))))))))
    (if
      (i32.and
        (i32.eqz (bitset.get $LexBits.comment (local.get $t)))
        (i32.and (i32.ne (local.get $t) (enum.get $Lex.eof)) (i32.eqz (global.get $tsxStreamMode))))
      (then
        (global.set $prevLto (global.get $lto))
        (global.set $lto (local.get $t))))
    (local.get $t))

  ;; Find the byte after the `}` matching `{` at $from, then restore $ptr.
  ;; Return $end for unfinished expressions. If $from is not `{`, return
  ;; the next byte. When $from < $end, the result must advance past $from
  ;; so MDX tag scans always progress.
  ;;
  ;; Use the token scanner with JSX enabled and $jsxMute set.
  ;; Otherwise `</li>` inside `{items.map((i) => <li>{i}</li>)}` can appear
  ;; to start a regex and hide the closing brace.
  ;; Use $hlTsxExpression to highlight an expression while finding its end.
  (func $tsxExpressionEnd (param $from i32) (param $body i32) (result i32)
    (local $save i32)
    (local $to i32)
    (local $t i32)
    (local $m i32)
    (if (i32.ge_u (local.get $from) (global.get $end))
      (then (return (global.get $end))))
    (local.set $save (global.get $ptr))
    (global.set $ecmaFeatures (i32.const 3))
    (global.set $ptr (local.get $from))
    (global.set $sourceStart (local.get $from))
    (global.set $lto (enum.get $Lex.eof))
    (global.set $prevLto (enum.get $Lex.eof))
    (global.set $prevTok (enum.get $Lex.eof))
    (global.set $nlBefore (i32.const 0))
    (global.set $braceDepth (i32.const 0))
    (global.set $jsTemplateLexSp (i32.const 0))
    (global.set $brkSp (i32.const 0))
    (global.set $rxCloser (i32.const 0))
    (global.set $ternaryTop (i32.const 0))
    (global.set $jsxSp (i32.const 0))
    (global.set $jsxMute (i32.const 1))
    (call $sigReset)
    (if (i32.ne (call $nextToken) (enum.get $Lex.l_brace))
      (then (local.set $to (i32.add (local.get $from) (i32.const 1))))
      (else
        (block $done
          (loop $token
            ;; jsx TAG/CONTENT modes scan bytes, not tokens (see $hlEcmaImpl)
            (local.set $m (call $jsxTopMode))
            (if
              (i32.and (i32.ne (local.get $m) (i32.const 0)) (i32.ne (local.get $m) (i32.const 3)))
              (then
                (if (i32.ge_u (global.get $ptr) (global.get $end))
                  (then
                    (local.set $to (global.get $end))
                    (br $done)))
                (call $jsxRunBytes (local.get $m))
                (br $token)))
            (local.set $t (call $nextToken))
            (if (i32.eq (local.get $t) (enum.get $Lex.eof))
              (then
                (local.set $to (global.get $end))
                (br $done)))
            (if (i32.eq (local.get $t) (enum.get $Lex.r_brace))
              (then
                ;; a `}` closing a jsx expression container resumes markup
                (if (i32.eq (local.get $m) (i32.const 3))
                  (then
                    (if (i32.le_s (global.get $braceDepth) (i32.load offset=4 (call $jsxTopSlot)))
                      (then
                        (call $jsxPop)
                        (br $token)))))
                (if (i32.and (i32.eqz (local.get $m)) (i32.eqz (global.get $braceDepth)))
                  (then
                    (local.set $to (global.get $rhs))
                    (br $done)))))
            ;; a `<` in operand position with a tag-like shape opens jsx;
            ;; nested ifs, so the shape checks run only on a `<`
            (if
              (if (result i32)
                (i32.eq (local.get $t) (enum.get $Lex.l_angle))
                (then
                  (if (result i32)
                    (call $jsxCanStart (global.get $prevTok))
                    (then (call $jsxValidate (global.get $rhs)))
                    (else (i32.const 0))))
                (else (i32.const 0)))
              (then
                (global.set $ptr (global.get $rhs))
                (call $jsxPush (i32.const 1) (call $jsxEmitName))
                (br $token)))
            ;; comments are transparent to prev, as in the lexer
            (if (i32.eqz (bitset.get $LexBits.comment (local.get $t)))
              (then (global.set $prevTok (local.get $t))))
            (br $token)))))
    (global.set $jsxMute (i32.const 0))
    (global.set $ptr (local.get $save))
    (local.get $to))

  ;; Emit [$from,$to) as $hl with separate string.escape spans.
  ;; Include only the available hex digits after `\u` or `\x`, and braces
  ;; for `\u{...}`. Short escapes must not consume the following byte.
  ;; Keep escaped UTF-8 characters whole.
  (func $emitEscaped (param $hl i32) (param $from i32) (param $to i32)
    (local $seg i32)
    (local $e i32)
    (local $c i32)
    (local.set $seg (local.get $from))
    (block $done
      (loop $l
        ;; hop to the next backslash, 16 bytes per step
        (local.set $from
          (call $scanFindSpecial
            (local.get $from)
            (local.get $to)
            (i32.const 92)
            (i32.const 0)
            (i32.const 0)))
        (br_if $done (i32.ge_u (local.get $from) (local.get $to)))
        (call $emitTok (local.get $hl) (local.get $seg) (local.get $from))
        (local.set $c (call $tsxByte (i32.add (local.get $from) (i32.const 1))))
        (if (i32.eq (local.get $c) (i32.const "u"))
          (then
            (if (i32.eq (call $tsxByte (i32.add (local.get $from) (i32.const 2))) (i32.const "{"))
              ;; `\u{...}`: the hex run (leading zeros allowed) + closing brace
              (then
                (local.set $e
                  (call $scanHexRun (i32.add (local.get $from) (i32.const 3)) (i32.const 16)))
                (if
                  (i32.and
                    (i32.lt_u (local.get $e) (local.get $to))
                    (i32.eq (i32.load8_u (local.get $e)) (i32.const "}")))
                  (then (local.set $e (i32.add (local.get $e) (i32.const 1))))))
              (else
                (local.set $e
                  (call $scanHexRun (i32.add (local.get $from) (i32.const 2)) (i32.const 4))))))
          (else
            (if (i32.eq (local.get $c) (i32.const "x"))
              (then
                (local.set $e
                  (call $scanHexRun (i32.add (local.get $from) (i32.const 2)) (i32.const 2))))
              (else (local.set $e (i32.add (local.get $from) (i32.const 2)))))))
        (local.set $e (call $utf8SpanEnd (local.get $e) (local.get $to)))
        (call $emitTok (enum.get $Token.string.escape) (local.get $from) (local.get $e))
        (local.set $from (local.get $e))
        (local.set $seg (local.get $e))
        (br $l)))
    (call $emitTok (local.get $hl) (local.get $seg) (local.get $to)))

  ;; the first byte at or after $p that is not a space or tab, or $rhs
  (func $blanksEnd (param $p i32) (param $rhs i32) (result i32)
    (local $c i32)
    (block $done
      (loop $blank
        (br_if $done (i32.ge_u (local.get $p) (local.get $rhs)))
        (local.set $c (i32.load8_u (local.get $p)))
        (br_if $done
          (i32.eqz (i32.or (i32.eq (local.get $c) (i32.const 32)) (i32.eq (local.get $c) (i32.const 9)))))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $blank)))
    (local.get $p))

  ;; Choose a template's embedded language from the pending marker.
  ;; Do not embed while a metadata key still needs its colon.
  ;; For Angular `template:`, require `<`, `@`, or `{` at the start of the
  ;; backtick's line content, or an empty remainder. Text such as `%s | Site`
  ;; stays a string. Restrict lookahead to this line for streaming consistency.
  (func $jsTemplateOpenState (param $lhs i32) (param $rhs i32) (result i32)
    (local $m i32)
    (local $p i32)
    (local $c i32)
    (local.set $m (global.get $jsTemplateMarker))
    (if (i32.and (local.get $m) (i32.const 0x40000000))
      (then (return (i32.const 0))))
    (if (i32.ge_s (local.get $m) (i32.const 0))
      (then (return (local.get $m))))
    (local.set $p (call $blanksEnd (i32.add (local.get $lhs) (i32.const 1)) (local.get $rhs)))
    (if (i32.ge_u (local.get $p) (local.get $rhs))
      (then (return (local.get $m))))
    (local.set $c (i32.load8_u (local.get $p)))
    (if
      (i32.or
        (i32.or
          (i32.eq (local.get $c) (i32.const "<"))
          (i32.eq (local.get $c) (i32.const "@")))
        (i32.or
          (i32.eq (local.get $c) (i32.const "{"))
          (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13)))))
      (then (return (local.get $m))))
    (i32.const 0))

  ;; Emit a template token. Mark trailing `${` as punctuation.special.
  ;; If $leadBrace is set, mark leading `}` the same way.
  ;; Marked templates use HTML or CSS. Others use strings with escape spans.
  ;; Save embedded state across substitutions so nested templates cannot
  ;; change the surrounding HTML/CSS state. Chunk continuations pass
  ;; $leadBrace = 0 because their first byte is template text.
  (func $emitTemplate
    (param $lhs i32)
    (param $rhs i32)
    (param $dollarBrace i32)
    (param $leadBrace i32)
    (param $closed i32)
    (local $p i32)
    (local $e i32)
    (local $c i32)
    (local.set $p (local.get $lhs))
    (local.set $c (i32.load8_u (local.get $lhs)))
    (if (local.get $leadBrace)
      (then
        (if (i32.eq (local.get $c) (i32.const 96))
          (then
            (global.set $jsTemplateState
              (call $jsTemplateOpenState (local.get $lhs) (local.get $rhs))))
          (else
            (if (global.get $jsTemplateEmitSp)
              (then
                (global.set $jsTemplateEmitSp
                  (i32.sub (global.get $jsTemplateEmitSp) (i32.const 1)))
                (global.set $jsTemplateState
                  (i32.load
                    (i32.add
                      (i32.const $mem.jsTemplateFn)
                      (i32.shl (global.get $jsTemplateEmitSp) (i32.const 2)))))))))))
    (if (i32.and (local.get $leadBrace) (i32.eq (local.get $c) (i32.const "}")))
      (then
        (local.set $p (i32.add (local.get $lhs) (i32.const 1)))
        (call $emitTok (enum.get $Token.punctuation.special) (local.get $lhs) (local.get $p))))
    (local.set $e (local.get $rhs))
    (if (local.get $dollarBrace)
      (then
        (local.set $e (i32.sub (local.get $rhs) (i32.const 2)))
        (if (i32.lt_u (local.get $e) (local.get $p))
          (then (local.set $e (local.get $p))))))
    (if (global.get $jsTemplateState)
      (then
        (if (i32.and (local.get $leadBrace) (i32.eq (local.get $c) (i32.const 96)))
          (then
            (local.set $p (i32.add (local.get $lhs) (i32.const 1)))
            (call $emitTok (enum.get $Token.string) (local.get $lhs) (local.get $p))))
        (if
          (i32.ge_s
            (select
              (i32.and (global.get $jsTemplateState) (i32.const 511))
              (global.get $jsTemplateState)
              (global.get $externalEmbedding))
            (i32.const 256))
          (then
            (call $emitCssTemplateBody (local.get $p) (i32.sub (local.get $e) (local.get $closed))))
          (else
            (call $emitHtmlTemplateBody
              (local.get $p)
              (i32.sub (local.get $e) (local.get $closed)))))
        (if (local.get $closed)
          (then
            (if (global.get $externalEmbedding)
              (then
                (call $embedEnd
                  (i32.shr_u
                    (i32.and (global.get $jsTemplateState) (i32.const 0x7fffffff))
                    (i32.const 9)))))
            (call $emitTok
              (enum.get $Token.string)
              (i32.sub (local.get $e) (i32.const 1))
              (local.get $e)))))
      (else (call $emitEscaped (enum.get $Token.string) (local.get $p) (local.get $e))))
    (call $emitTok (enum.get $Token.punctuation.special) (local.get $e) (local.get $rhs))
    (if (local.get $dollarBrace)
      (then
        (if (i32.lt_u (global.get $jsTemplateEmitSp) (i32.const 256))
          (then
            (i32.store
              (i32.add
                (i32.const $mem.jsTemplateFn)
                (i32.shl (global.get $jsTemplateEmitSp) (i32.const 2)))
              (global.get $jsTemplateState))
            (global.set $jsTemplateEmitSp
              (i32.add (global.get $jsTemplateEmitSp) (i32.const 1)))))))
    (if (i32.or (local.get $dollarBrace) (local.get $closed))
      (then (global.set $jsTemplateState (i32.const 0)))))

  ;; the JSDoc tag word [$lhs,$rhs) - without the `@` - takes a name argument
  ;; (`@param {t} name`). words longer than 8 bytes match nothing; shorter
  ;; ones are masked to their length, so equality implies exact length too
  (func $isParamTag (param $lhs i32) (param $rhs i32) (result i32)
    (local $len i32)
    (local $w i64)
    (local.set $len (i32.sub (local.get $rhs) (local.get $lhs)))
    (if (i32.gt_u (local.get $len) (i32.const 8))
      (then (return (i32.const 0))))
    (local.set $w (i64.load (local.get $lhs)))
    (if (i32.lt_u (local.get $len) (i32.const 8))
      (then
        (local.set $w
          (i64.and
            (local.get $w)
            (i64.sub
              (i64.shl (i64.const 1) (i64.extend_i32_u (i32.shl (local.get $len) (i32.const 3))))
              (i64.const 1))))))
    (i32.or
      (i32.or
        (i32.or
          (i64.eq (local.get $w) (i64.const "param"))
          (i64.eq (local.get $w) (i64.const "arg")))
        (i32.or
          (i64.eq (local.get $w) (i64.const "argument"))
          (i64.eq (local.get $w) (i64.const "prop"))))
      (i32.or
        (i32.or
          (i64.eq (local.get $w) (i64.const "property"))
          (i64.eq (local.get $w) (i64.const "template")))
        (i32.or
          (i64.eq (local.get $w) (i64.const "typedef"))
          (i64.eq (local.get $w) (i64.const "callback"))))))

  ;; a JSDoc parameter path byte: identifier characters plus `.` for `opts.count`
  (func $docNameChar (param $c i32) (result i32)
    (i32.or
      (i32.or
        (i32.le_u (i32.sub (i32.or (local.get $c) (i32.const 32)) (i32.const "a")) (i32.const 25))
        (i32.le_u (i32.sub (local.get $c) (i32.const "0")) (i32.const 9)))
      (i32.or
        (i32.or (i32.eq (local.get $c) (i32.const "_")) (i32.eq (local.get $c) (i32.const "$")))
        (i32.eq (local.get $c) (i32.const ".")))))

  (func $docTagBoundary (param $c i32) (result i32)
    (i32.or (call $lexIsSpace (local.get $c)) (byteset.get "*{(" (local.get $c))))

  ;; Highlight JSDoc tags inside a documentation comment.
  ;; `@tag` is keyword.jsdoc. A balanced `{...}` group immediately after it
  ;; on the same line is type.jsdoc with punctuation.bracket braces.
  ;; After parameter-like tags, mark the next name path as variable.jsdoc.
  ;; Other text, including malformed syntax, remains comment.doc.
  ;; Bound every scan by $rhs, the end of this token, rather than $end.
  (func $emitDocCommentRange (param $lhs i32) (param $rhs i32) (param $skip i32)
    (local $seg i32)   ;; start of the pending comment.doc run
    (local $p i32)     ;; scan cursor
    (local $e i32)     ;; tag end
    (local $q i32)     ;; whitespace lookahead
    (local $b i32)     ;; brace / name scan cursor
    (local $c i32)
    (local $depth i32)
    (local $isParam i32)
    (local $unbalancedEnd i32)
    (local.set $seg (local.get $lhs))
    (local.set $p (i32.add (local.get $lhs) (local.get $skip)))
    (block $done
      (loop $scan
        ;; find the next `@` - 16 bytes per step
        (local.set $p
          (call $scanFindSpecial (local.get $p) (local.get $rhs) (i32.const "@") (i32.const 0) (i32.const 0)))
        (br_if $done (i32.ge_u (local.get $p) (local.get $rhs)))
        ;; a tag needs start-of-word context - whitespace, `*`, `{`, `(` -
        ;; so `user@host` in prose stays plain
        (local.set $c (i32.const 32))
        (if (i32.gt_u (local.get $p) (local.get $lhs))
          (then (local.set $c (i32.load8_u (i32.sub (local.get $p) (i32.const 1))))))
        (if (i32.eqz (call $docTagBoundary (local.get $c)))
          (then
            (local.set $p (i32.add (local.get $p) (i32.const 1)))
            (br $scan)))
        ;; ... and a letter after the `@`
        (local.set $e (i32.add (local.get $p) (i32.const 1)))
        (if (i32.ge_u (local.get $e) (local.get $rhs))
          (then
            (local.set $p (local.get $e))
            (br $scan)))
        (if
          (i32.gt_u
            (i32.sub (i32.or (i32.load8_u (local.get $e)) (i32.const 32)) (i32.const "a"))
            (i32.const 25))
          (then
            (local.set $p (local.get $e))
            (br $scan)))
        ;; tag body: letters and digits
        (block $tagEnd
          (loop $tag
            (local.set $e (i32.add (local.get $e) (i32.const 1)))
            (br_if $tagEnd (i32.ge_u (local.get $e) (local.get $rhs)))
            (local.set $c (i32.load8_u (local.get $e)))
            (br_if $tag
              (i32.le_u
                (i32.sub (i32.or (local.get $c) (i32.const 32)) (i32.const "a"))
                (i32.const 25)))
            (br_if $tag (i32.le_u (i32.sub (local.get $c) (i32.const "0")) (i32.const 9)))))
        (call $emitTok (enum.get $Token.comment.doc) (local.get $seg) (local.get $p))
        (call $emitTok (enum.get $Token.keyword.jsdoc) (local.get $p) (local.get $e))
        (local.set $isParam
          (call $isParamTag (i32.add (local.get $p) (i32.const 1)) (local.get $e)))
        (local.set $seg (local.get $e))
        (local.set $p (local.get $e))
        ;; optional `{type}` after the tag
        (block $noType
          (local.set $q (call $blanksEnd (local.get $p) (local.get $rhs)))
          (br_if $noType (i32.ge_u (local.get $q) (local.get $rhs)))
          (br_if $noType (i32.ne (i32.load8_u (local.get $q)) (i32.const "{")))
          ;; scan to the balanced `}` - an unclosed group, or one running
          ;; past the line, stays plain
          (local.set $b (i32.add (local.get $q) (i32.const 1)))
          (local.set $depth (i32.const 1))
          (loop $brace
            (if (i32.ge_u (local.get $b) (local.get $rhs))
              (then
                (local.set $unbalancedEnd (local.get $b))
                (br $noType)))
            (local.set $c (i32.load8_u (local.get $b)))
            (if (byteset.get "\n\r" (local.get $c))
              (then
                (local.set $unbalancedEnd (local.get $b))
                (br $noType)))
            ;; WARNING: after a failed scan, stop each retry at the next tag on that line.
            (if (i32.and
                  (i32.lt_u (local.get $b) (local.get $unbalancedEnd))
                  (i32.eq (local.get $c) (i32.const "@")))
              (then
                (br_if $noType
                  (call $docTagBoundary (i32.load8_u (i32.sub (local.get $b) (i32.const 1)))))))
            (if (i32.eq (local.get $c) (i32.const "{"))
              (then (local.set $depth (i32.add (local.get $depth) (i32.const 1)))))
            (if (i32.eq (local.get $c) (i32.const "}"))
              (then (local.set $depth (i32.sub (local.get $depth) (i32.const 1)))))
            (local.set $b (i32.add (local.get $b) (i32.const 1)))
            (br_if $brace (local.get $depth)))
          (call $emitTok (enum.get $Token.comment.doc) (local.get $seg) (local.get $q))
          (call $emitTok
            (enum.get $Token.punctuation.bracket)
            (local.get $q)
            (i32.add (local.get $q) (i32.const 1)))
          (call $emitTok
            (enum.get $Token.type.jsdoc)
            (i32.add (local.get $q) (i32.const 1))
            (i32.sub (local.get $b) (i32.const 1)))
          (call $emitTok
            (enum.get $Token.punctuation.bracket)
            (i32.sub (local.get $b) (i32.const 1))
            (local.get $b))
          (local.set $seg (local.get $b))
          (local.set $p (local.get $b)))
        ;; the tag's name argument
        (if (local.get $isParam)
          (then
            (block $noName
              (local.set $q (call $blanksEnd (local.get $p) (local.get $rhs)))
              (br_if $noName (i32.ge_u (local.get $q) (local.get $rhs)))
              (if (i32.eq (i32.load8_u (local.get $q)) (i32.const "["))
                (then (local.set $q (i32.add (local.get $q) (i32.const 1)))))
              (local.set $b (local.get $q))
              (block $nameEnd
                (loop $name
                  (br_if $nameEnd (i32.ge_u (local.get $b) (local.get $rhs)))
                  (br_if $nameEnd (i32.eqz (call $docNameChar (i32.load8_u (local.get $b)))))
                  (local.set $b (i32.add (local.get $b) (i32.const 1)))
                  (br $name)))
              (br_if $noName (i32.eq (local.get $b) (local.get $q)))
              (call $emitTok (enum.get $Token.comment.doc) (local.get $seg) (local.get $q))
              (call $emitTok (enum.get $Token.variable.jsdoc) (local.get $q) (local.get $b))
              (local.set $seg (local.get $b))
              (local.set $p (local.get $b)))))
        (br $scan)))
    (call $emitTok (enum.get $Token.comment.doc) (local.get $seg) (local.get $rhs)))

  (func $emitDocComment (param $lhs i32) (param $rhs i32)
    (call $emitDocCommentRange (local.get $lhs) (local.get $rhs) (i32.const 3)))

  ;; does the block comment token [$lhs,$rhs) lack its closing `*/`? The
  ;; shortest closed comment is `/**/`, so a bare `/*/` still counts as open
  (func $blockCommentOpen (param $lhs i32) (param $rhs i32) (result i32)
    (i32.or
      (i32.lt_u (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 4))
      (i32.ne (i32.load16_u (i32.sub (local.get $rhs) (i32.const 2))) (i32.const 0x2f2a))))

  ;; is the block comment token [$lhs,$rhs) a `/** ... */` doc comment? A
  ;; third `*` marks one, except for the empty `/**/`. A comment still open at
  ;; the token's end is judged by its opener alone, so a `/**` cut at a chunk
  ;; boundary reads the same as the closed comment the whole-buffer run sees
  (func $isDocComment (param $lhs i32) (param $rhs i32) (result i32)
    (i32.and
      (i32.eq (call $tsxByte (i32.add (local.get $lhs) (i32.const 2))) (i32.const "*"))
      (i32.or
        (i32.gt_u (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 4))
        (call $blockCommentOpen (local.get $lhs) (local.get $rhs)))))

  ;; Entry points compose with the shared pipeline in tsx.wat.
  (func $hlJs
    (call $hlEcma (i32.const 0)))
  (func $hlJsStream (param $reset i32)
    (call $hlEcmaStream (i32.const 0) (local.get $reset)))
)
