(module
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.elixirWords 176)
  (memory-region $mem.elixirBuiltins 24)
  (memory-region $mem.elixirDocs 16)

  (import "@pierre/wat-tools/common.wat")

  ;; Keep dot contexts last so $exName can check them together.
  (enum $ExAfter
    "other" "def" "operand" "attribute" "module" "pipe" "capture"
    "dot" "moduleDot" "pipeDot" "captureDot")

  ;; The low byte is the token. Bit 8 marks a definition. Bit 9
  ;; marks names that have keyword colors only in calls.
  (keyword-table $exWords $mem.elixirWords $mem.elixirWords+176
    (group $Token.keyword.control "do" "fn" "end" "else" "after" "catch" "rescue")
    (group $Token.keyword.control+512
      "if" "for" "case" "cond" "with" "raise" "throw" "unless"
      "quote" "unquote" "unquote_splicing" "super" "try")
    (group $Token.keyword.declaration+768
      "def" "defp" "defn" "defnp" "defmacro" "defmacrop" "defguard" "defdelegate")
    (group $Token.keyword.declaration+512
      "defmodule" "defprotocol" "defimpl" "defstruct" "defexception" "defoverridable" "defcallback")
    (group $Token.keyword.import+512 "use" "alias" "import" "require")
    (group $Token.keyword.operator "in" "or" "and" "not" "when")
    (group $Token.boolean "true" "false")
    (group $Token.constant.builtin "nil"))

  (keyword-table $exDocs $mem.elixirDocs $mem.elixirDocs+16
    (group "doc" "typedoc" "moduledoc"))

  ;; Skip the common prefix so the table can distinguish __DIR__ from
  ;; __ENV__ and __CALLER__ from __MODULE__.
  (keyword-table $exBuiltins $mem.elixirBuiltins $mem.elixirBuiltins+24
    (group "DIR__" "ENV__" "CALLER__" "MODULE__" "STACKTRACE__"))

  ;; The table hashes receive and reraise like require, and defguardp
  ;; like defmacrop. Compare those words directly when the lookup misses.
  (func $exWordHl (param $lhs i32) (param $rhs i32) (param $prev i32) (result i32)
    (local $hl i32)
    (local $n i32)
    (local $word i64)
    (if (i32.eq (i32.load16_u (local.get $lhs)) (i32.const "__"))
      (then
        (if
          (i32.eqz (keyword-table.get $exBuiltins (i32.add (local.get $lhs) (i32.const 2)) (local.get $rhs)))
          (then (return (i32.const -1))))
        ;; Kernel.SpecialForms defines these names with defmacro.
        (return
          (select (enum.get $Token.function.definition) (enum.get $Token.constant.builtin)
            (i32.eq (local.get $prev) (enum.get $ExAfter.def))))))
    (local.set $hl (keyword-table.value $exWords (local.get $lhs) (local.get $rhs)))
    (if (i32.ne (local.get $hl) (i32.const -1))
      (then (return (local.get $hl))))
    (local.set $n (i32.sub (local.get $rhs) (local.get $lhs)))
    (if (i32.eq (local.get $n) (i32.const 7))
      (then
        (local.set $word (i64.and (i64.load (local.get $lhs)) (i64.const 0x00ffffffffffffff)))
        (if
          (i32.or
            (i64.eq (local.get $word) (i64.const "receive"))
            (i64.eq (local.get $word) (i64.const "reraise")))
          (then (return (i32.or (enum.get $Token.keyword.control) (i32.const 512)))))))
    (if (i32.eq (local.get $n) (i32.const 9))
      (then
        (if
          (i32.and
            (i64.eq (i64.load (local.get $lhs)) (i64.const "defguard"))
            (i32.eq (i32.load8_u offset=8 (local.get $lhs)) (i32.const "p")))
          (then (return (i32.or (enum.get $Token.keyword.declaration) (i32.const 768)))))))
    (i32.const -1))

  (func $exUpper (param $c i32) (result i32)
    (i32.le_u (i32.sub (local.get $c) (i32.const "A")) (i32.const 25)))

  ;; Distinguish access and calls from the beginning of a range.
  (func $exDotAt (param $p i32) (result i32)
    (i32.and
      (i32.eq (call $templateByte (local.get $p)) (i32.const "."))
      (i32.ne (call $templateByte (i32.add (local.get $p) (i32.const 1))) (i32.const "."))))

  ;; A keyword key ends in a colon followed by space or a line break.
  ;; Also accept a trailing colon while the user is still typing.
  (func $exKeyColon (param $p i32) (result i32)
    (if (i32.ne (call $templateByte (local.get $p)) (i32.const ":"))
      (then (return (i32.const 0))))
    (local.set $p (i32.add (local.get $p) (i32.const 1)))
    (i32.or (i32.eq (local.get $p) (global.get $end)) (call $lexIsSpace (call $templateByte (local.get $p)))))

  ;; Unquoted atoms and keyword keys can contain @. A name can end
  ;; in one question mark or exclamation mark, including after @attr.
  (func $exScanName
    (local $c i32)
    (call $scanIdentRun (i32.const "@"))
    (local.set $c (call $templateByte (global.get $ptr)))
    (if (byteset.get "?!" (local.get $c))
      (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1))))))

  (func $exCloser (param $open i32) (result i32)
    (if (i32.eq (local.get $open) (i32.const "("))
      (then (return (i32.const ")"))))
    (if (i32.eq (local.get $open) (i32.const "["))
      (then (return (i32.const "]"))))
    (if (i32.eq (local.get $open) (i32.const "{"))
      (then (return (i32.const "}"))))
    (if (i32.eq (local.get $open) (i32.const "<"))
      (then (return (i32.const ">"))))
    (local.get $open))

  ;; Skip simple interpolations so inner quotes do not end a quoted key.
  ;; On another opening brace, keep the string color even for a real key.
  ;; Matching nested braces here would duplicate the lexer's rules for
  ;; ignoring braces in strings, sigils and character codes.
  (func $exQuotedKey (param $p i32) (param $q i32) (result i32)
    (local $start i32)
    (local $back i32)
    (local $c i32)
    (local $inside i32)
    (local.set $start (local.get $p))
    (loop $scan
      (local.set $p
        (call $scanFind3 (local.get $p)
          (select (i32.const "}") (local.get $q) (local.get $inside))
          (select (i32.const "{") (i32.const "#") (local.get $inside))
          (i32.const 10)))
      (local.set $c (call $templateByte (local.get $p)))
      (if (i32.or (i32.eqz (local.get $c)) (i32.eq (local.get $c) (i32.const 10)))
        (then (return (i32.const 0))))
      ;; Only an odd number of backslashes escapes this byte.
      (local.set $back (local.get $p))
      (loop $slashes
        (local.set $back (i32.sub (local.get $back) (i32.const 1)))
        (br_if $slashes (i32.eq (i32.load8_u (local.get $back)) (i32.const 92))))
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br_if $scan (i32.and (i32.sub (local.get $p) (local.get $back)) (i32.const 1)))
      (if (i32.eq (local.get $c) (i32.const "#"))
        (then
          (br_if $scan (i32.ne (call $templateByte (local.get $p)) (i32.const "{")))
          (local.set $p (i32.add (local.get $p) (i32.const 1)))
          (local.set $inside (i32.const 1))
          (br $scan)))
      (if (local.get $inside)
        (then
          (if (i32.eq (local.get $c) (i32.const "{")) (then (return (i32.const 0))))
          (local.set $inside (i32.const 0))
          (br $scan))))
    (if (i32.eqz (call $exKeyColon (local.get $p))) (then (return (i32.const 0))))
    (i32.eqz (call $lexGapHasBreak (local.get $start) (local.get $p))))

  ;; The low byte holds the closer. Bits 8, 9 and 10 mark a sigil,
  ;; a raw sigil and a heredoc. The token type starts at bit 16.
  ;; Return zero without advancing if no literal starts here.
  ;; In a doc attribute, only ~s and ~S count as string sigils.
  (func $exOpenLiteral (param $p i32) (param $doc i32) (result i32)
    (local $q i32)
    (local $name i32)
    (local $flags i32)
    (local $hl i32)
    (local.set $q (call $templateByte (local.get $p)))
    (local.set $hl (select (enum.get $Token.comment.doc) (enum.get $Token.string) (local.get $doc)))
    (if (i32.eq (local.get $q) (i32.const "~"))
      (then
        (local.set $name (call $templateByte (i32.add (local.get $p) (i32.const 1))))
        (local.set $p (i32.add (local.get $p) (i32.const 2)))
        (if (i32.le_u (i32.sub (local.get $name) (i32.const "A")) (i32.const 25))
          (then
            ;; A multi-letter name such as I18N is always a raw sigil.
            (local.set $flags (i32.const 0x300))
            (block $named
              (loop $more
                (local.set $q (call $templateByte (local.get $p)))
                (br_if $named (i32.eqz (byteset.get "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789" (local.get $q))))
                (local.set $name (i32.const 0))
                (local.set $p (i32.add (local.get $p) (i32.const 1)))
                (br $more))))
          (else
            (if (i32.gt_u (i32.sub (local.get $name) (i32.const "a")) (i32.const 25))
              (then (return (i32.const 0))))
            (local.set $flags (i32.const 0x100))
            (local.set $q (call $templateByte (local.get $p)))))
        (if (i32.eqz (byteset.get "\22'([{<|/" (local.get $q)))
          (then (return (i32.const 0))))
        (if (i32.eqz (byteset.get "sS" (local.get $name)))
          (then
            (if (local.get $doc) (then (return (i32.const 0))))
            (local.set $hl
              (select
                (enum.get $Token.string.regex)
                (enum.get $Token.string.special)
                (byteset.get "rR" (local.get $name))))))
        (local.set $q (call $exCloser (local.get $q))))
      (else
        (if (i32.eqz (byteset.get "\22'" (local.get $q)))
          (then (return (i32.const 0))))))
    (global.set $ptr (i32.add (local.get $p) (i32.const 1)))
    (if
      (i32.and
        (byteset.get "\22'" (local.get $q))
        (i32.and
          (i32.eq (call $templateByte (global.get $ptr)) (local.get $q))
          (i32.eq (call $templateByte (i32.add (global.get $ptr) (i32.const 1))) (local.get $q))))
      (then
        (local.set $flags (i32.or (local.get $flags) (i32.const 0x400)))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 2))))
      (else
        (if (i32.eqz (i32.or (local.get $flags) (local.get $doc)))
          (then
            (if (call $exQuotedKey (global.get $ptr) (local.get $q))
              (then (local.set $hl (enum.get $Token.string.special.symbol))))))))
    (i32.or (i32.or (local.get $q) (local.get $flags)) (i32.shl (local.get $hl) (i32.const 16))))

  ;; Extend a two-byte escape only when its digits match. Leave the
  ;; closing quote and the following expression to the literal scanner.
  (func $exEscapeEnd (param $p i32) (result i32)
    (local $c i32)
    (local $start i32)
    (local $e i32)
    (local.set $c (call $templateByte (i32.add (local.get $p) (i32.const 1))))
    (if (i32.eqz (byteset.get "ux" (local.get $c)))
      (then (return (call $lexEscapeEnd (local.get $p)))))
    (local.set $start (i32.add (local.get $p) (i32.const 2)))
    (if (i32.eq (call $templateByte (local.get $start)) (i32.const "{"))
      (then
        (local.set $p (i32.add (local.get $start) (i32.const 1)))
        (local.set $e (call $scanHexRun (local.get $p) (i32.const 6)))
        (if
          (i32.and
            (i32.gt_u (local.get $e) (local.get $p))
            (i32.eq (call $templateByte (local.get $e)) (i32.const "}")))
          (then (return (i32.add (local.get $e) (i32.const 1)))))
        (return (local.get $start))))
    (if (i32.eq (local.get $c) (i32.const "x"))
      (then (return (call $scanHexRun (local.get $start) (i32.const 2)))))
    (local.set $e (call $scanHexRun (local.get $start) (i32.const 4)))
    (select (local.get $e) (local.get $start)
      (i32.eq (i32.sub (local.get $e) (local.get $start)) (i32.const 4))))

  ;; Scan the body until the closing delimiter (1), interpolation (2)
  ;; or the current input boundary (0). A paired sigil such as ~s(...)
  ;; ends at the first unescaped closer. Extra openers are plain text.
  (func $exLiteralBody (param $lit i32) (param $full i32) (result i32)
    (local $seg i32)
    (local $close i32)
    (local $raw i32)
    (local $hash i32)
    (local $c i32)
    (local $e i32)
    (local $hl i32)
    (local.set $seg (global.get $ptr))
    (local.set $close (i32.and (local.get $lit) (i32.const 255)))
    (local.set $raw (i32.and (local.get $lit) (i32.const 0x200)))
    (local.set $hl (i32.shr_u (local.get $lit) (i32.const 16)))
    (local.set $hash
      (select (local.get $close) (i32.const "#") (i32.or (local.get $raw) (local.get $full))))
    (loop $scan
      ;; Skip the SIMD search when an escape, interpolation or closer
      ;; starts at the cursor. This is common after a previous escape.
      (local.set $c (call $templateByte (global.get $ptr)))
      (if
        (i32.and
          (i32.ne (local.get $c) (i32.const 92))
          (i32.and (i32.ne (local.get $c) (local.get $close)) (i32.ne (local.get $c) (local.get $hash))))
        (then
          (global.set $ptr
            (call $scanFind3 (global.get $ptr) (local.get $close) (i32.const 92) (local.get $hash)))))
      (if (i32.ge_u (global.get $ptr) (global.get $end))
        (then
          (call $emitTok (local.get $hl) (local.get $seg) (global.get $ptr))
          (return (i32.const 0))))
      (local.set $c (i32.load8_u (global.get $ptr)))
      (local.set $e (i32.add (global.get $ptr) (i32.const 1)))
      (if (i32.eq (local.get $c) (local.get $close))
        (then
          (if (i32.and (local.get $lit) (i32.const 0x400))
            (then
              ;; A heredoc ends only at the first nonblank byte of a line.
              (if
                (i32.or
                  (call $lexLineByteBefore (global.get $ptr))
                  (i32.or
                    (i32.ne (call $templateByte (local.get $e)) (local.get $close))
                    (i32.ne (call $templateByte (i32.add (local.get $e) (i32.const 1))) (local.get $close))))
                (then
                  (global.set $ptr (local.get $e))
                  (br $scan)))
              (local.set $e (i32.add (local.get $e) (i32.const 2)))))
          (global.set $ptr (local.get $e))
          (if (i32.and (local.get $lit) (i32.const 0x100))
            (then
              (loop $modifiers
                (local.set $c (call $templateByte (global.get $ptr)))
                (if (byteset.get "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789" (local.get $c))
                  (then
                    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                    (br $modifiers))))))
          (if (i32.eq (local.get $hl) (enum.get $Token.string.special.symbol))
            (then
              (global.set $ptr (i32.add (global.get $ptr) (call $exKeyColon (global.get $ptr))))))
          (call $emitTok (local.get $hl) (local.get $seg) (global.get $ptr))
          (return (i32.const 1))))
      (if (i32.eq (local.get $c) (i32.const 92))
        (then
          ;; Keep a heredoc line continuation with its text.
          (if (i32.and (local.get $lit) (i32.const 0x400))
            (then
              (local.set $c (call $templateByte (local.get $e)))
              (if (byteset.get "\0a\0d" (local.get $c))
                (then
                  (global.set $ptr (local.get $e))
                  (br $scan)))))
          ;; Only a backslash before the closer escapes a raw sigil byte.
          (if (local.get $raw)
            (then
              (if (i32.ne (call $templateByte (local.get $e)) (local.get $close))
                (then
                  (global.set $ptr (local.get $e))
                  (br $scan)))))
          (call $emitTok (local.get $hl) (local.get $seg) (global.get $ptr))
          (local.set $e (call $exEscapeEnd (global.get $ptr)))
          (call $emitTok (enum.get $Token.string.escape) (global.get $ptr) (local.get $e))
          (global.set $ptr (local.get $e))
          (local.set $seg (local.get $e))
          (br $scan)))
      (if (i32.eq (call $templateByte (local.get $e)) (i32.const "{"))
        (then
          (call $emitTok (local.get $hl) (local.get $seg) (global.get $ptr))
          (local.set $e (i32.add (local.get $e) (i32.const 1)))
          (call $emitTok (enum.get $Token.punctuation.special) (global.get $ptr) (local.get $e))
          (global.set $ptr (local.get $e))
          (return (i32.const 2))))
      (global.set $ptr (local.get $e))
      (br $scan))
    (i32.const 0))

  ;; Elixir uses << and >> for bitstrings. The three-byte shifts and
  ;; arrows must stay together so a suffix cannot open a bitstring.
  (func $exBitstring (param $c i32) (param $next i32) (param $last i32) (result i32)
    (i32.and
      (i32.and (byteset.get "<>" (local.get $c)) (i32.eq (local.get $c) (local.get $next)))
      (i32.and
        (i32.ne (local.get $last) (local.get $c))
        (i32.or (i32.eq (local.get $c) (i32.const ">")) (i32.ne (local.get $last) (i32.const "~"))))))

  ;; Return the longest operator starting here. The caller handles
  ;; bitstring delimiters before this lookup.
  (func $exOperatorSize (param $c i32) (param $c2 i32) (param $c3 i32) (result i32)
    (if (i32.eq (local.get $c) (local.get $c2))
      (then
        (if (i32.and (i32.eq (local.get $c2) (local.get $c3)) (byteset.get "&+-.<=>^|~" (local.get $c)))
          (then (return (i32.const 3))))
        (if (i32.and (i32.eq (local.get $c) (i32.const "<")) (i32.eq (local.get $c3) (i32.const "~")))
          (then (return (i32.const 3))))
        (return (i32.add (i32.const 1) (byteset.get "&*+-./:=\5c|" (local.get $c))))))
    (if (i32.eq (local.get $c2) (i32.const ">"))
      (then
        (if (i32.eq (local.get $c) (i32.const "~"))
          (then (return (i32.add (i32.const 2) (i32.eq (local.get $c3) (i32.const ">"))))))
        (return (i32.add (i32.const 1) (byteset.get "-<=|" (local.get $c))))))
    (if (i32.eq (local.get $c2) (i32.const "="))
      (then
        (if (i32.eq (local.get $c) (i32.const "!"))
          (then (return (i32.add (i32.const 2) (i32.eq (local.get $c3) (i32.const "="))))))
        (return (i32.add (i32.const 1) (byteset.get "<>" (local.get $c))))))
    (if (i32.eq (local.get $c) (i32.const "<"))
      (then
        (if (i32.and (byteset.get "|~" (local.get $c2)) (i32.eq (local.get $c3) (i32.const ">")))
          (then (return (i32.const 3))))
        (return (i32.add (i32.const 1) (byteset.get "-~" (local.get $c2))))))
    (i32.add (i32.const 1)
      (i32.and (i32.eq (local.get $c) (i32.const "=")) (i32.eq (local.get $c2) (i32.const "~")))))

  ;; Return the byte length of one symbolic name in an atom or keyword key.
  ;; In :++==:-- the first name ends before ==.
  (func $exSymbolSize (param $p i32) (param $c i32) (param $c2 i32) (result i32)
    (local $c3 i32)
    (local $word i32)
    (if (i32.eq (local.get $c) (i32.const "{"))
      (then (return (select (i32.const 2) (i32.const 0) (i32.eq (local.get $c2) (i32.const "}"))))))
    (local.set $c3 (call $templateByte (i32.add (local.get $p) (i32.const 2))))
    (if (i32.eq (local.get $c) (i32.const "%"))
      (then
        (return (select (i32.const 3) (i32.const 1)
          (i32.and (i32.eq (local.get $c2) (i32.const "{")) (i32.eq (local.get $c3) (i32.const "}")))))))
    (if (i32.le_u (i32.add (local.get $p) (i32.const 4)) (global.get $end))
      (then
        (local.set $word (i32.load (local.get $p)))
        (if (i32.or (i32.eq (local.get $word) (i32.const "<<>>")) (i32.eq (local.get $word) (i32.const "..//")))
          (then (return (i32.const 4))))))
    (call $exOperatorSize (local.get $c) (local.get $c2) (local.get $c3)))

  ;; Emit one name and return the context for the next token.
  (func $exName (param $lhs i32) (param $c i32) (param $prev i32) (result i32)
    (local $rhs i32)
    (local $p i32)
    (local $c2 i32)
    (local $kind i32)
    (local $hl i32)
    (local $after i32)
    (local $capture i32)
    (call $exScanName)
    (local.set $rhs (global.get $ptr))
    (block $name
      (if (call $exKeyColon (local.get $rhs))
        (then
          (global.set $ptr (i32.add (local.get $rhs) (i32.const 1)))
          (local.set $hl (enum.get $Token.string.special.symbol))
          (br $name)))
      (if (call $exUpper (local.get $c))
        (then
          (local.set $after (enum.get $ExAfter.module))
          (local.set $hl (enum.get $Token.type))
          (br $name)))
      (if (i32.eq (local.get $prev) (enum.get $ExAfter.attribute))
        (then
          (local.set $hl (enum.get $Token.attribute))
          (br $name)))
      (if (i32.ge_u (local.get $prev) (enum.get $ExAfter.dot))
        (then
          (local.set $hl
            (select (enum.get $Token.function.method) (enum.get $Token.property)
              (i32.or
                (i32.eq (local.get $prev) (enum.get $ExAfter.moduleDot))
                (call $exCall (local.get $lhs) (local.get $rhs)))))
          (br $name)))
      (local.set $kind (call $exWordHl (local.get $lhs) (local.get $rhs) (local.get $prev)))
      (if (i32.ge_s (local.get $kind) (i32.const 0))
        (then
          (local.set $hl (i32.and (local.get $kind) (i32.const 255)))
          (br_if $name (i32.eqz (i32.and (local.get $kind) (i32.const 512))))
          ;; A macro can start a nested block, as in do quote do.
          ;; Pass zero to accept do without checking the line prefix.
          (if (i32.eqz (call $exCall (i32.const 0) (local.get $rhs)))
            (then
              (local.set $hl
                (select (enum.get $Token.function.definition) (enum.get $Token.variable)
                  (i32.eq (local.get $prev) (enum.get $ExAfter.def))))
              (br $name)))
          ;; In defmacro def(args), the second def is itself the name.
          (if (i32.and (local.get $kind) (i32.const 256))
            (then
              (if (i32.ne (local.get $prev) (enum.get $ExAfter.def))
                (then (local.set $after (enum.get $ExAfter.def))))))
          (br $name)))
      (if (i32.eq (local.get $prev) (enum.get $ExAfter.def))
        (then
          ;; In def x + y or def x and y, x is the left operand.
          ;; The word operators and, in, not in and or start with a, i,
          ;; n or o. A guard starts with when and keeps the definition.
          (local.set $p (call $lexSkipSpaceAt (local.get $rhs)))
          (local.set $c2 (call $templateByte (local.get $p)))
          (local.set $hl (enum.get $Token.function.definition))
          (if (byteset.get "!&*+-./:<=>\5c^|~aino" (local.get $c2))
            (then
              (if (i32.eqz (call $exCall (local.get $lhs) (local.get $rhs)))
                (then
                  (local.set $after (enum.get $ExAfter.operand))
                  (local.set $hl (enum.get $Token.variable))))))
          (br $name)))
      (local.set $hl
        (select (enum.get $Token.function) (enum.get $Token.variable)
          (call $exCall (local.get $lhs) (local.get $rhs)))))
    ;; A pipe or capture can target the last name in a chain.
    ;; A capture needs an arity, as in &mod.run/2.
    (local.set $capture
      (i32.or
        (i32.eq (local.get $prev) (enum.get $ExAfter.capture))
        (i32.eq (local.get $prev) (enum.get $ExAfter.captureDot))))
    (if
      (i32.or
        (local.get $capture)
        (i32.or
          (i32.eq (local.get $prev) (enum.get $ExAfter.pipe))
          (i32.eq (local.get $prev) (enum.get $ExAfter.pipeDot))))
      (then
        (local.set $p (call $lexSkipSpaceAt (local.get $rhs)))
        (local.set $c2 (call $templateByte (local.get $p)))
        (if
          (i32.and
            (i32.ne (local.get $after) (enum.get $ExAfter.module))
            (call $exDotAt (local.get $p)))
          (then
            (local.set $after
              (select (enum.get $ExAfter.capture) (enum.get $ExAfter.pipe) (local.get $capture)))))
        (if
          (select
            (i32.and
              (i32.eq (local.get $c2) (i32.const "/"))
              (call $lexIsDigit
                (call $templateByte (call $lexSkipSpaceAt (i32.add (local.get $p) (i32.const 1))))))
            ;; Operators with higher precedence than |> take the name as
            ;; an operand. Only in and not in can still start with i or n
            ;; here. $exCall already recognized ordinary word arguments.
            (i32.and
              (i32.eqz (byteset.get "[.+-*/^in" (local.get $c2)))
              (i32.or
                (i32.ne (local.get $c2) (i32.const "<"))
                (i32.ne (call $templateByte (i32.add (local.get $p) (i32.const 1))) (i32.const ">"))))
            (local.get $capture))
          (then
            (if (i32.eq (local.get $hl) (enum.get $Token.variable))
              (then (local.set $hl (enum.get $Token.function))))
            (if (i32.eq (local.get $hl) (enum.get $Token.property))
              (then (local.set $hl (enum.get $Token.function.method))))))))
    ;; Only variables use the unused-name color. A callback,
    ;; key, field or built-in can also start with an underscore.
    (if
      (i32.and
        (i32.eq (local.get $c) (i32.const "_"))
        (i32.eq (local.get $hl) (enum.get $Token.variable)))
      (then (local.set $hl (enum.get $Token.comment))))
    (call $emitTok (local.get $hl) (local.get $lhs) (global.get $ptr))
    (local.get $after))

  ;; $lit holds the open literal. During interpolation $iLit holds
  ;; the suspended literal and $interp counts braces. Save one outer
  ;; pair for nested interpolation. Deeper literals keep #{ as text.
  (func $hlElixir
    (local $c i32)
    (local $c2 i32)
    (local $c3 i32)
    (local $gap i32)
    (local $lhs i32)
    (local $rhs i32)
    (local $p i32)
    (local $hl i32)
    (local $status i32)
    (local $after i32)
    (local $prev i32)
    (local $interp i32)
    (local $lit i32)
    (local $iLit i32)
    (local $outerLit i32)
    (local $outerBraces i32)
    (call $lexEmitLeadingContinuation)
    (block $done
      (loop $next
        (if (local.get $lit)
          (then
            (local.set $status (call $exLiteralBody (local.get $lit) (local.get $outerLit)))
            (br_if $done (i32.eqz (local.get $status)))
            (if (i32.eq (local.get $status) (i32.const 2))
              (then
                (local.set $outerLit (local.get $iLit))
                (local.set $outerBraces (local.get $interp))
                (local.set $iLit (local.get $lit))
                (local.set $interp (i32.const 1))))
            (local.set $lit (i32.const 0))
            (br $next)))

        (local.set $gap (global.get $ptr))
        (call $scanWhitespace)
        (call $emitGap (local.get $gap) (global.get $ptr))
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $lhs (global.get $ptr))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (if (i32.eq (local.get $c) (i32.const "#"))
          (then
            (call $lexLineComment (i32.const 1) (enum.get $Token.comment))
            (br $next)))
        (local.set $prev (local.get $after))
        (local.set $after (enum.get $ExAfter.other))

        (if (call $lexIsNameStart (local.get $c))
          (then
            (local.set $after (call $exName (local.get $lhs) (local.get $c) (local.get $prev)))
            (br $next)))

        (local.set $c2 (call $templateByte (i32.add (global.get $ptr) (i32.const 1))))
        (local.set $c3 (call $templateByte (i32.add (global.get $ptr) (i32.const 2))))
        (if (byteset.get "~\22'" (local.get $c))
          (then
            (local.set $lit (call $exOpenLiteral (local.get $lhs) (i32.const 0)))
            (if (local.get $lit)
              (then
                (call $emitTok (i32.shr_u (local.get $lit) (i32.const 16)) (local.get $lhs) (global.get $ptr))
                (br $next)))))

        ;; Distinguish the `::` operator from the atom `:::`
        (if (i32.eq (local.get $c) (i32.const ":"))
          (then
            (if (i32.or (i32.eq (local.get $c2) (i32.const 34)) (i32.eq (local.get $c2) (i32.const 39)))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
                (call $emitTok
                  (enum.get $Token.string.special.symbol)
                  (local.get $lhs)
                  (global.get $ptr))
                (local.set $lit
                  (i32.or (local.get $c2) (i32.shl (enum.get $Token.string.special.symbol) (i32.const 16))))
                (br $next)))
            (if (call $lexIsNameStart (local.get $c2))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (call $exScanName)
                ;; An atom used as a receiver names an Erlang module.
                (local.set $hl (enum.get $Token.string.special.symbol))
                (local.set $p (call $lexSkipSpaceAt (global.get $ptr)))
                (if (call $exDotAt (local.get $p))
                  (then
                    (local.set $p (call $lexSkipSpaceAt (i32.add (local.get $p) (i32.const 1))))
                    (if (i32.eqz (call $exUpper (call $templateByte (local.get $p))))
                      (then
                        (local.set $after (enum.get $ExAfter.module))
                        (local.set $hl (enum.get $Token.type))))))
                (call $emitTok (local.get $hl) (local.get $lhs) (global.get $ptr))
                (br $next)))
            (if
              (i32.or
                (byteset.get "!%&*+-./<=>@\5c^|~{" (local.get $c2))
                (i32.and (i32.eq (local.get $c2) (i32.const ":")) (i32.eq (local.get $c3) (i32.const ":"))))
              (then
                (local.set $p (i32.add (local.get $lhs) (i32.const 1)))
                (local.set $rhs (call $exSymbolSize (local.get $p) (local.get $c2) (local.get $c3)))
                (if (local.get $rhs)
                  (then
                    (global.set $ptr (i32.add (local.get $p) (local.get $rhs)))
                    (call $emitTok (enum.get $Token.string.special.symbol) (local.get $lhs) (global.get $ptr))
                    (br $next)))))))

        ;; A doc attribute and its literal share a color. An attribute
        ;; read or a metadata key such as since: leaves later strings alone.
        (block $notAttribute
          (br_if $notAttribute (i32.ne (local.get $c) (i32.const "@")))
          (local.set $p (call $lexSkipSpaceAt (i32.add (local.get $lhs) (i32.const 1))))
          (local.set $c2 (call $templateByte (local.get $p)))
          (if (byteset.get "\0a\0d" (local.get $c2))
            (then
              (local.set $after (enum.get $ExAfter.attribute))
              (global.set $ptr (local.get $p))
              (call $emitTok (enum.get $Token.attribute) (local.get $lhs) (global.get $ptr))
              (br $next)))
          (br_if $notAttribute
            (i32.or (call $exUpper (local.get $c2)) (i32.eqz (call $lexIsNameStart (local.get $c2)))))
          (global.set $ptr (local.get $p))
          (call $exScanName)
          (local.set $rhs (global.get $ptr))
          (block $attribute
            (br_if $attribute (i32.eqz (keyword-table.get $exDocs (local.get $p) (local.get $rhs))))
            (local.set $p (call $lexSkipSpaceAt (local.get $rhs)))
            (local.set $lit (call $exOpenLiteral (local.get $p) (i32.const 1)))
            (if (i32.eqz (local.get $lit))
              (then
                (local.set $c (call $templateByte (local.get $p)))
                (br_if $attribute (i32.eqz (byteset.get "tf" (local.get $c))))
                (global.set $ptr (local.get $p))
                (call $exScanName)
                (if
                  (i32.or
                    (i32.ne (keyword-table.value $exWords (local.get $p) (global.get $ptr)) (enum.get $Token.boolean))
                    (i32.eq (call $templateByte (global.get $ptr)) (i32.const ":")))
                  (then
                    (global.set $ptr (local.get $rhs))
                    (br $attribute)))))
            (call $emitTok (enum.get $Token.comment.doc) (local.get $lhs) (global.get $ptr))
            (br $next))
          (call $emitTok (enum.get $Token.attribute) (local.get $lhs) (local.get $rhs))
          (br $next))

        ;; `?c` character codes: `?a`, `?é`, and escapes such as `?\n`. A
        ;; plain character must not run into a name (`?ab` is not one); an
        ;; escape is always one, but never takes a line break.
        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const "?"))
            (i32.or (i32.ge_u (local.get $c2) (i32.const 32)) (i32.eq (local.get $c2) (i32.const 9))))
          (then
            (if (i32.eq (local.get $c2) (i32.const 92))
              (then
                (local.set $p
                  (select
                    (call $lexEscapeEnd (i32.add (local.get $lhs) (i32.const 1)))
                    (i32.const 0)
                    (i32.gt_u (local.get $c3) (i32.const 13)))))
              (else
                (local.set $p
                  (call $utf8SpanEnd (i32.add (global.get $ptr) (i32.const 2)) (global.get $end)))
                (if (call $lexIsIdentContinue (call $templateByte (local.get $p)))
                  (then (local.set $p (i32.const 0))))))
            (if (local.get $p)
              (then
                (global.set $ptr (local.get $p))
                (call $emitTok (enum.get $Token.constant) (local.get $lhs) (global.get $ptr))
                (br $next)))))

        (if
          (i32.or
            (call $lexIsDigit (local.get $c))
            (i32.and (i32.eq (local.get $c) (i32.const ".")) (call $lexIsDigit (local.get $c2))))
          (then
            (call $lexScanNumber)
            (call $emitTok (enum.get $Token.number) (local.get $lhs) (global.get $ptr))
            (br $next)))

        ;; A symbolic key such as +: or <<>>: takes precedence over
        ;; the operator or brackets at the start of the key.
        (local.set $rhs (i32.const 0))
        (if (byteset.get "!%&*+-./:<=>?@\5c^|~{" (local.get $c))
          (then
            (local.set $rhs
              (i32.add (local.get $lhs) (call $exSymbolSize (local.get $lhs) (local.get $c) (local.get $c2))))
            (if (call $exKeyColon (local.get $rhs))
              (then
                (global.set $ptr (i32.add (local.get $rhs) (i32.const 1)))
                (call $emitTok (enum.get $Token.string.special.symbol) (local.get $lhs) (global.get $ptr))
                (br $next)))))

        (if (call $exBitstring (local.get $c) (local.get $c2) (local.get $c3))
          (then
            (global.set $ptr (i32.add (local.get $lhs) (i32.const 2)))
            (call $emitTok (enum.get $Token.punctuation.bracket) (local.get $lhs) (global.get $ptr))
            (br $next)))
        (if (byteset.get "()[]{}" (local.get $c))
          (then
            ;; def(name, do: value) has the same head as def name, do: value.
            (if
              (i32.and
                (i32.eq (local.get $prev) (enum.get $ExAfter.def))
                (i32.eq (local.get $c) (i32.const "(")))
              (then (local.set $after (enum.get $ExAfter.def))))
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
                        ;; the brace matching `#{` returns to the literal body
                        (call $emitTok
                          (enum.get $Token.punctuation.special)
                          (local.get $lhs)
                          (global.get $ptr))
                        (local.set $lit (local.get $iLit))
                        (local.set $iLit (local.get $outerLit))
                        (local.set $interp (local.get $outerBraces))
                        (local.set $outerLit (i32.const 0))
                        (local.set $outerBraces (i32.const 0))
                        (br $next)))))))
            (call $emitTok (enum.get $Token.punctuation.bracket) (local.get $lhs) (global.get $ptr))
            (br $next)))
        (if (i32.or (i32.eq (local.get $c) (i32.const ",")) (i32.eq (local.get $c) (i32.const ";")))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok
              (enum.get $Token.punctuation.delimiter)
              (local.get $lhs)
              (global.get $ptr))
            (br $next)))
        (if
          (i32.and (i32.eq (local.get $c) (i32.const ".")) (i32.ne (local.get $c2) (i32.const ".")))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            ;; A dot between aliases belongs to the module name. A call
            ;; or field access uses the dot operator.
            (local.set $hl (enum.get $Token.operator))
            (local.set $after
              (select (enum.get $ExAfter.pipeDot) (enum.get $ExAfter.dot)
                (i32.eq (local.get $prev) (enum.get $ExAfter.pipe))))
            (if (i32.eq (local.get $prev) (enum.get $ExAfter.capture))
              (then (local.set $after (enum.get $ExAfter.captureDot))))
            (if (i32.eq (local.get $prev) (enum.get $ExAfter.module))
              (then
                (local.set $after (enum.get $ExAfter.moduleDot))
                (if (call $exUpper (call $templateByte (call $lexSkipSpaceAt (global.get $ptr))))
                  (then (local.set $hl (enum.get $Token.type))))))
            (call $emitTok (local.get $hl) (local.get $lhs) (global.get $ptr))
            (br $next)))
        ;; `%Struct{}` and `%{}`
        (if (i32.eq (local.get $c) (i32.const "%"))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok (enum.get $Token.punctuation) (local.get $lhs) (global.get $ptr))
            (br $next)))
        ;; `&1` captures
        (if (i32.and (i32.eq (local.get $c) (i32.const "&")) (call $lexIsDigit (local.get $c2)))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $lexScanNumber)
            (call $emitTok (enum.get $Token.variable.special) (local.get $lhs) (global.get $ptr))
            (br $next)))

        (if (local.get $rhs)
          (then
            (global.set $ptr (local.get $rhs))
            (if
              (i32.and
                (i32.and (i32.eq (local.get $c) (i32.const "|")) (i32.eq (local.get $c2) (i32.const ">")))
                (i32.ne (local.get $prev) (enum.get $ExAfter.operand)))
              (then (local.set $after (enum.get $ExAfter.pipe))))
            (if (i32.and (i32.eq (local.get $c) (i32.const "&")) (i32.ne (local.get $c2) (i32.const "&")))
              (then (local.set $after (enum.get $ExAfter.capture))))
            ;; Three dots form an identifier, for example in [term(), ...].
            (local.set $hl
              (select (enum.get $Token.variable) (enum.get $Token.operator)
                (i32.and
                  (i32.eq (local.get $c) (i32.const "."))
                  (i32.eq (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 3)))))
            (call $emitTok (local.get $hl) (local.get $lhs) (global.get $ptr))
            (br $next)))

        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (call $emitTok (enum.get $Token.none) (local.get $lhs) (global.get $ptr))
        (br $next))))

  ;; A bare do belongs to the call at the start of the expression.
  ;; Look past a simple receiver in mod.fun do or case map.key do.
  (func $exBlockHead (param $p i32) (result i32)
    (local $c i32)
    ;; After a dot or assignment, skip spaces (1) and one name (2).
    (local $skip i32)
    (loop $back
      (if (i32.le_u (local.get $p) (global.get $srcBase))
        (then (return (i32.const 1))))
      (local.set $p (i32.sub (local.get $p) (i32.const 1)))
      (local.set $c (i32.load8_u (local.get $p)))
      (if (byteset.get " \09" (local.get $c))
        (then
          (local.set $skip (i32.eq (local.get $skip) (i32.const 1)))
          (br $back)))
      ;; A clause body can start a new call on the same line as ->.
      (if
        (i32.and
          (i32.eq (local.get $c) (i32.const ">"))
          (i32.gt_u (local.get $p) (global.get $srcBase)))
        (then
          (return (i32.eq (i32.load8_u (i32.sub (local.get $p) (i32.const 1))) (i32.const "-")))))
      (if (byteset.get ".=" (local.get $c))
        (then
          (if (i32.eq (local.get $skip) (i32.const 1)) (then (return (i32.const 0))))
          (local.set $skip (i32.const 1))
          (br $back)))
      (if (local.get $skip)
        (then
          (if (i32.or (call $lexIsIdentContinue (local.get $c)) (byteset.get "!?@" (local.get $c)))
            (then
              (local.set $skip (i32.const 2))
              (br $back))))))
    (byteset.get "\0a\0d([{;" (local.get $c)))

  ;; Block keywords and word operators usually end an argument.
  ;; A key, an anonymous function or unary not starts a new one.
  (func $exArgWord (param $lhs i32) (param $p i32) (result i32)
    (local $e i32)
    (local $c i32)
    (local $kind i32)
    (local.set $e (local.get $p))
    (loop $word
      (local.set $e (i32.add (local.get $e) (i32.const 1)))
      (if (i32.gt_u (i32.sub (local.get $e) (local.get $p)) (i32.const 6))
        (then (return (i32.const 1))))
      (local.set $c (call $templateByte (local.get $e)))
      (br_if $word (call $lexIsIdentContinue (local.get $c))))
    (if (i32.or (byteset.get "?!" (local.get $c)) (call $exKeyColon (local.get $e)))
      (then (return (i32.const 1))))
    (local.set $kind (keyword-table.value $exWords (local.get $p) (local.get $e)))
    (if (i32.eq (local.get $kind) (enum.get $Token.keyword.control))
      (then
        (if (i32.eq (i32.load16_u (local.get $p)) (i32.const "do"))
          (then (return (call $exBlockHead (local.get $lhs)))))
        (return (i32.eq (i32.load16_u (local.get $p)) (i32.const "fn")))))
    (if (i32.ne (local.get $kind) (enum.get $Token.keyword.operator))
      (then (return (i32.const 1))))
    (if (i32.ne (i32.load16_u (local.get $p)) (i32.const "no"))
      (then (return (i32.const 0))))
    (local.set $p (call $lexSkipSpaceAt (local.get $e)))
    (i32.or
      (i32.lt_u (global.get $end) (i32.add (local.get $p) (i32.const 2)))
      (i32.or
        (i32.ne (i32.load16_u (local.get $p)) (i32.const "in"))
        (call $lexIsIdentContinue (call $templateByte (i32.add (local.get $p) (i32.const 2)))))))

  ;; Parentheses can touch the name. Other arguments need a space,
  ;; so map[key] is access and map [key] is a call with a list.
  (func $exCall (param $lhs i32) (param $p i32) (result i32)
    (local $c i32)
    (local $c2 i32)
    (local $c3 i32)
    (local.set $c (call $templateByte (local.get $p)))
    (if (i32.eqz (byteset.get " \09" (local.get $c)))
      (then (return (i32.eq (local.get $c) (i32.const "(")))))
    (local.set $p (call $lexSkipSpaceAt (local.get $p)))
    (local.set $c (call $templateByte (local.get $p)))
    (if (call $lexIsNameStart (local.get $c))
      (then (return (call $exArgWord (local.get $lhs) (local.get $p)))))
    (if (byteset.get "0123456789\22'([{%@?" (local.get $c))
      (then (return (i32.const 1))))
    (local.set $c2 (call $templateByte (i32.add (local.get $p) (i32.const 1))))
    (local.set $c3 (call $templateByte (i32.add (local.get $p) (i32.const 2))))
    (if (i32.eq (local.get $c) (i32.const ":"))
      (then (return (i32.or (i32.ne (local.get $c2) (i32.const ":")) (i32.eq (local.get $c3) (i32.const ":"))))))
    (if (i32.eq (local.get $c) (i32.const "<"))
      (then (return (call $exBitstring (local.get $c) (local.get $c2) (local.get $c3)))))
    (if (i32.eq (local.get $c) (i32.const "~"))
      (then (return (i32.or (call $lexIsNameStart (local.get $c2)) (i32.eq (local.get $c2) (i32.const "~"))))))
    ;; In f -x the sign touches its operand. In x - y it is binary.
    (if (byteset.get "+-!^&" (local.get $c))
      (then
        (return
          (i32.and
            (i32.gt_u (local.get $c2) (i32.const 32))
            (i32.eq (call $exOperatorSize (local.get $c) (local.get $c2) (local.get $c3)) (i32.const 1))))))
    (i32.const 0))
)
