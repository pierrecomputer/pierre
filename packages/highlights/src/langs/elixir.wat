(module
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.elixirWords 192)
  (memory-region $mem.elixirBuiltins 24)

  (import "@pierre/wat-tools/common.wat")

  ;; The low byte selects the token. The next byte marks a function
  ;; or module definition so the next name gets its definition color.
  (keyword-table $exWords $mem.elixirWords $mem.elixirWords+192
    (group $Token.keyword.control
      "do" "if" "fn" "end" "for" "case" "cond" "else" "with" "after" "catch" "raise" "throw"
      "unless" "rescue" "quote" "unquote" "unquote_splicing" "super" "try")
    (group $Token.keyword.declaration+256
      "def" "defp" "defmacro" "defmacrop" "defguard" "defdelegate")
    (group $Token.keyword.declaration+512 "defmodule" "defprotocol" "defimpl")
    (group $Token.keyword.declaration "defstruct" "defexception" "defoverridable" "defcallback")
    (group $Token.keyword.import "use" "alias" "import" "require")
    (group $Token.keyword.operator "in" "or" "and" "not" "when")
    (group $Token.boolean "true" "false")
    (group $Token.constant.builtin "nil")
    (group $Token.comment.doc "@doc" "@typedoc" "@moduledoc"))

  ;; Skip the common prefix so the table can distinguish __DIR__ from
  ;; __ENV__ and __CALLER__ from __MODULE__.
  (keyword-table $exBuiltins $mem.elixirBuiltins $mem.elixirBuiltins+24
    (group "DIR__" "ENV__" "CALLER__" "MODULE__" "STACKTRACE__"))

  ;; The table hashes receive and reraise like require, and defguardp
  ;; like defmacrop. Compare those words directly when the lookup misses.
  (func $exWordHl (param $lhs i32) (param $rhs i32) (result i32)
    (local $hl i32)
    (local $n i32)
    (local $word i64)
    (if (i32.eq (i32.load16_u (local.get $lhs)) (i32.const "__"))
      (then
        (return
          (select
            (enum.get $Token.variable.special)
            (i32.const -1)
            (keyword-table.get $exBuiltins (i32.add (local.get $lhs) (i32.const 2)) (local.get $rhs))))))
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
          (then (return (enum.get $Token.keyword.control))))))
    (if (i32.eq (local.get $n) (i32.const 9))
      (then
        (if
          (i32.and
            (i64.eq (i64.load (local.get $lhs)) (i64.const "defguard"))
            (i32.eq (i32.load8_u offset=8 (local.get $lhs)) (i32.const "p")))
          (then (return (i32.or (enum.get $Token.keyword.declaration) (i32.const 256)))))))
    (i32.const -1))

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

  ;; Check for a keyword colon after the next unescaped quote on
  ;; this line. Do this before emitting the opening quote so the key
  ;; keeps its color across escapes and simple interpolations.
  (func $exQuotedKey (param $p i32) (param $q i32) (result i32)
    (local $back i32)
    (loop $scan
      (local.set $p (call $scanFind3 (local.get $p) (local.get $q) (i32.const 10) (i32.const 13)))
      (if (i32.ne (call $templateByte (local.get $p)) (local.get $q))
        (then (return (i32.const 0))))
      ;; Only an odd number of backslashes escapes this quote.
      (local.set $back (local.get $p))
      (loop $slashes
        (local.set $back (i32.sub (local.get $back) (i32.const 1)))
        (br_if $slashes (i32.eq (i32.load8_u (local.get $back)) (i32.const 92))))
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br_if $scan (i32.and (i32.sub (local.get $p) (local.get $back)) (i32.const 1))))
    (call $exKeyColon (local.get $p)))

  ;; The low byte holds the closer. Bits 8, 9 and 10 mark a sigil,
  ;; a raw sigil and a heredoc. The token type starts at bit 16.
  ;; Return zero without advancing if the tilde starts an operator.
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
        (if (i32.eqz (local.get $doc))
          (then
            (local.set $hl
              (select
                (enum.get $Token.string.regex)
                (select (enum.get $Token.string) (enum.get $Token.string.special) (byteset.get "sS" (local.get $name)))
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
      (global.set $ptr
        (call $scanFind3 (global.get $ptr) (local.get $close) (i32.const 92) (local.get $hash)))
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

  ;; Unquoted atoms can name an operator or a syntax node such as
  ;; :{}, :%{} or :<<>>. Consume just one name, even next to an operator.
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

  ;; $lit holds the open literal. During interpolation $iLit holds
  ;; the suspended literal and $interp counts braces. Save one outer
  ;; pair for nested interpolation. Deeper literals keep #{ as text.
  ;; $decl selects a definition name. $member follows a dot.
  (func $hlElixir
    (local $c i32)
    (local $c2 i32)
    (local $c3 i32)
    (local $gap i32)
    (local $lhs i32)
    (local $rhs i32)
    (local $p i32)
    (local $kind i32)
    (local $hl i32)
    (local $status i32)
    (local $decl i32)
    (local $member i32)
    (local $wasMember i32)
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
        (local.set $c2 (call $templateByte (i32.add (global.get $ptr) (i32.const 1))))
        (local.set $c3 (call $templateByte (i32.add (global.get $ptr) (i32.const 2))))
        ;; only `.` sets $member and a comment keeps it; every other token
        ;; clears it
        (local.set $wasMember (local.get $member))
        (local.set $member (i32.const 0))

        (if (i32.eq (local.get $c) (i32.const "#"))
          (then
            (call $lexLineComment (i32.const 1) (enum.get $Token.comment))
            (local.set $member (local.get $wasMember))
            (br $next)))

        (if (byteset.get "~\22'" (local.get $c))
          (then
            (local.set $lit (call $exOpenLiteral (local.get $lhs) (i32.const 0)))
            (if (local.get $lit)
              (then
                (call $emitTok (i32.shr_u (local.get $lit) (i32.const 16)) (local.get $lhs) (global.get $ptr))
                (br $next)))))

        ;; A double colon separates types. The atom naming it is :::.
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
                (call $emitTok
                  (enum.get $Token.string.special.symbol)
                  (local.get $lhs)
                  (global.get $ptr))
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
        (if (i32.and (i32.eq (local.get $c) (i32.const "@")) (call $lexIsNameStart (local.get $c2)))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $exScanName)
            (local.set $rhs (global.get $ptr))
            (block $attribute
              (br_if $attribute
                (i32.ne (keyword-table.value $exWords (local.get $lhs) (local.get $rhs)) (enum.get $Token.comment.doc)))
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
            (br $next)))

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
                (call $emitTok (enum.get $Token.string.special) (local.get $lhs) (global.get $ptr))
                (br $next)))))

        (if (call $lexIsNameStart (local.get $c))
          (then
            (call $exScanName)
            (local.set $c3 (call $templateByte (global.get $ptr)))
            (local.set $rhs (global.get $ptr))
            (local.set $p (call $lexSkipSpaceAt (local.get $rhs)))
            (if (i32.and (i32.eqz (local.get $wasMember)) (call $exKeyColon (local.get $rhs)))
              (then
                (global.set $ptr (i32.add (local.get $rhs) (i32.const 1)))
                (call $emitTok
                  (enum.get $Token.string.special.symbol)
                  (local.get $lhs)
                  (global.get $ptr))
                (local.set $decl (i32.const 0))
                (br $next)))
            (local.set $kind
              (select
                (i32.const -1)
                (call $exWordHl (local.get $lhs) (local.get $rhs))
                (local.get $wasMember)))
            (if (i32.ge_s (local.get $kind) (i32.const 0))
              (then
                (local.set $hl (i32.and (local.get $kind) (i32.const 255)))
                (local.set $decl (i32.shr_u (local.get $kind) (i32.const 8))))
              (else
                (if (local.get $decl)
                  (then
                    (local.set $hl
                      (select
                        (enum.get $Token.function.definition)
                        (enum.get $Token.type)
                        (i32.eq (local.get $decl) (i32.const 1))))
                    ;; `defmodule Foo.Bar` keeps the head open through the dots
                    (if
                      (i32.eqz
                        (i32.and
                          (i32.eq (local.get $decl) (i32.const 2))
                          (i32.eq (local.get $c3) (i32.const "."))))
                      (then (local.set $decl (i32.const 0)))))
                  (else
                    (if
                      (i32.le_u
                        (i32.sub (local.get $c) (i32.const "A"))
                        (i32.const 25))
                      (then (local.set $hl (enum.get $Token.type)))
                      (else
                        (local.set $c2 (call $templateByte (local.get $p)))
                        (if (local.get $wasMember)
                          (then
                            (local.set $hl
                              (select
                                (enum.get $Token.function.method)
                                (enum.get $Token.property)
                                (i32.eq (local.get $c2) (i32.const "(")))))
                          (else
                            ;; `foo(` and `foo arg` are calls; `_x` and the
                            ;; rest are variables
                            (if
                              (i32.or
                                (i32.eq (local.get $c3) (i32.const "("))
                                (i32.and
                                  (i32.gt_u (local.get $p) (local.get $rhs))
                                  (i32.or
                                    (i32.or
                                      (i32.eq (local.get $c2) (i32.const 34))
                                      (i32.eq (local.get $c2) (i32.const 39)))
                                    (i32.or
                                      (i32.and
                                        (i32.eq (local.get $c2) (i32.const ":"))
                                        (call $lexIsNameStart
                                          (call $templateByte (i32.add (local.get $p) (i32.const 1)))))
                                      (i32.or
                                        (i32.eq (local.get $c2) (i32.const "@"))
                                        (i32.and
                                          (call $lexIsNameStart (local.get $c2))
                                          (call $exArgWord (local.get $p))))))))
                              (then (local.set $hl (enum.get $Token.function)))
                              (else (local.set $hl (enum.get $Token.variable))))))))))))
            (call $emitTok (local.get $hl) (local.get $lhs) (local.get $rhs))
            (br $next)))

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
                        (local.set $decl (i32.const 0))
                        (br $next)))))))
            (call $emitTok (enum.get $Token.punctuation.bracket) (local.get $lhs) (global.get $ptr))
            (local.set $decl (i32.const 0))
            (br $next)))
        (if (i32.or (i32.eq (local.get $c) (i32.const ",")) (i32.eq (local.get $c) (i32.const ";")))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok
              (enum.get $Token.punctuation.delimiter)
              (local.get $lhs)
              (global.get $ptr))
            (local.set $decl (i32.const 0))
            (br $next)))
        (if
          (i32.and (i32.eq (local.get $c) (i32.const ".")) (i32.ne (local.get $c2) (i32.const ".")))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok
              (enum.get $Token.punctuation.delimiter)
              (local.get $lhs)
              (global.get $ptr))
            (local.set $member (i32.const 1))
            (br $next)))
        ;; `%Struct{}` and `%{}`
        (if (i32.eq (local.get $c) (i32.const "%"))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok (enum.get $Token.punctuation.special) (local.get $lhs) (global.get $ptr))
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

  ;; Whether the word at $p can be a bare argument: 1 for a name that is not
  ;; a keyword, 0 for a keyword such as the `do` of a block.
  (func $exArgWord (param $p i32) (result i32)
    (local $e i32)
    (local.set $e (local.get $p))
    (block $done
      (loop $l
        (br_if $done (i32.ge_u (local.get $e) (global.get $end)))
        (br_if $done (i32.eqz (call $lexIsIdentContinue (i32.load8_u (local.get $e)))))
        (local.set $e (i32.add (local.get $e) (i32.const 1)))
        (br $l)))
    (i32.eqz (keyword-table.get $exWords (local.get $p) (local.get $e))))
)
