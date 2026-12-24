(module
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.elixirWords 176)
  (memory-region $mem.elixirBuiltins 24)

  (import "@pierre/wat-tools/common.wat")

  ;; The low byte selects the token. The next byte marks a function
  ;; or module definition so the next name gets its definition color.
  (keyword-table $exWords $mem.elixirWords $mem.elixirWords+176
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
    (group $Token.constant.builtin "nil"))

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

  ;; Scan a literal body from $ptr, where its unemitted bytes start
  ;; ($seg). $lit packs the body: its $close byte in bits 0-7, the $open
  ;; byte that nests in bits 8-15 (zero when none), and $flags above. The
  ;; body ends at $close - tripled when $flags bit 3 is set - at nesting
  ;; depth zero, with $depth the nesting already open. $flags bit 0 enables
  ;; escapes and `#{}` interpolation, bit 1 marks a sigil that carries
  ;; modifier letters, bit 2 colors the body as a documentation comment,
  ;; bit 4 keeps the body on one line, bit 5 colors it as a regex, bit 6
  ;; lets a backslash escape only the delimiters (uppercase sigils such as
  ;; `~S"a\"b"`), and bit 7 colors it as a quoted atom. $nested is nonzero
  ;; inside an interpolation, where a nested literal keeps `#{` plain.
  ;; Returns the status in the low two bits - 1 past the closer, 2 past a
  ;; `#{` that opens an interpolation, emitted as punctuation.special, 0 at
  ;; $end or at the line break of a one-line body - and the nesting depth
  ;; still open in the bits above.
  (func $exLiteralBody
    (param $lit i32)
    (param $depth i32)
    (param $nested i32)
    (result i32)
    (local $seg i32)
    (local $close i32)
    (local $open i32)
    (local $flags i32)
    (local $c i32)
    (local $e i32)
    (local $hl i32)
    (local $status i32)
    (local $stop i32)
    (local $hash i32)
    (local.set $seg (global.get $ptr))
    (local.set $close (i32.and (local.get $lit) (i32.const 255)))
    (local.set $open (i32.and (i32.shr_u (local.get $lit) (i32.const 8)) (i32.const 255)))
    (local.set $flags (i32.shr_u (local.get $lit) (i32.const 16)))
    (local.set $hl
      (select
        (enum.get $Token.string.regex)
        (select
          (enum.get $Token.comment.doc)
          (select
            (enum.get $Token.string.special.symbol)
            (enum.get $Token.string)
            (i32.and (local.get $flags) (i32.const 128)))
          (i32.and (local.get $flags) (i32.const 4)))
        (i32.and (local.get $flags) (i32.const 32))))
    (local.set $stop (global.get $ptr))
    ;; $hash is the next `#` or nesting byte. It starts one below $ptr so the
    ;; first pass searches; after that a found byte stays valid until $ptr
    ;; passes it, so escapes before it don't rescan the rest of the body.
    (local.set $hash (i32.sub (global.get $ptr) (i32.const 1)))
    (block $done
      (loop $scan
        (if (i32.ge_u (global.get $ptr) (local.get $stop))
          (then
            ;; the line-break stop is a flag test: bit 5 alone (a multi-line
            ;; regex sigil) would otherwise stop at every line break without
            ;; advancing
            (local.set $stop
              (call $scanFindSpecial
                (global.get $ptr)
                (global.get $end)
                (local.get $close)
                (i32.and (local.get $flags) (i32.const 65))
                (i32.and (local.get $flags) (i32.const 16))))))
        (if (i32.gt_u (global.get $ptr) (local.get $hash))
          (then
            (local.set $hash
              (call $lexFindEither
                (global.get $ptr)
                (select
                  (i32.const "#")
                  (local.get $close)
                  (i32.and (local.get $flags) (i32.const 1)))
                (select (local.get $open) (local.get $close) (local.get $open))))))
        (global.set $ptr
          (select
            (local.get $hash)
            (local.get $stop)
            (i32.lt_u (local.get $hash) (local.get $stop))))
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (if (i32.eq (local.get $c) (local.get $close))
          (then
            (if (local.get $depth)
              (then
                (local.set $depth (i32.sub (local.get $depth) (i32.const 1)))
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (br $scan)))
            ;; a heredoc closes only on three closers
            (if (i32.and (local.get $flags) (i32.const 8))
              (then
                (if
                  (i32.eqz
                    (i32.and
                      (i32.eq
                        (call $templateByte (i32.add (global.get $ptr) (i32.const 1)))
                        (local.get $close))
                      (i32.eq
                        (call $templateByte (i32.add (global.get $ptr) (i32.const 2)))
                        (local.get $close))))
                  (then
                    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                    (br $scan)))))
            ;; the trailing quotes of a heredoc read below $end, so this
            ;; cannot overshoot; a sigil carries its modifier letters
            (global.set $ptr
              (i32.add
                (global.get $ptr)
                (select (i32.const 3) (i32.const 1) (i32.and (local.get $flags) (i32.const 8)))))
            (if (i32.and (local.get $flags) (i32.const 2))
              (then (call $lexScanIdent)))
            (local.set $status (i32.const 1))
            (br $done)))
        (if
          (i32.and
            (i32.ne (local.get $open) (i32.const 0))
            (i32.eq (local.get $c) (local.get $open)))
          (then
            (local.set $depth (i32.add (local.get $depth) (i32.const 1)))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (br $scan)))
        (br_if $done
          (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13))))
        (if (i32.eq (local.get $c) (i32.const 92))
          (then
            ;; an uppercase sigil keeps `\` literal, but it still hides a
            ;; delimiter that follows it
            (if (i32.eqz (i32.and (local.get $flags) (i32.const 1)))
              (then
                (local.set $e (call $templateByte (i32.add (global.get $ptr) (i32.const 1))))
                (global.set $ptr
                  (i32.add
                    (global.get $ptr)
                    (select
                      (i32.const 2)
                      (i32.const 1)
                      (i32.or
                        (i32.eq (local.get $e) (local.get $close))
                        (i32.and
                          (i32.ne (local.get $open) (i32.const 0))
                          (i32.eq (local.get $e) (local.get $open)))))))
                (br $scan)))
            (call $emitTok (local.get $hl) (local.get $seg) (global.get $ptr))
            (local.set $e (call $lexEscapeEnd (global.get $ptr)))
            (call $emitTok (enum.get $Token.string.escape) (global.get $ptr) (local.get $e))
            (global.set $ptr (local.get $e))
            (local.set $seg (global.get $ptr))
            (br $scan)))
        (if
          (i32.and
            (i32.eq (call $templateByte (i32.add (global.get $ptr) (i32.const 1))) (i32.const "{"))
            (i32.eqz (local.get $nested)))
          (then
            (call $emitTok (local.get $hl) (local.get $seg) (global.get $ptr))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
            (call $emitTok
              (enum.get $Token.punctuation.special)
              (i32.sub (global.get $ptr) (i32.const 2))
              (global.get $ptr))
            (return (i32.or (i32.const 2) (i32.shl (local.get $depth) (i32.const 2))))))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (br $scan)))
    (call $emitTok (local.get $hl) (local.get $seg) (global.get $ptr))
    (i32.or (local.get $status) (i32.shl (local.get $depth) (i32.const 2))))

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

  (func $exIsOp (param $c i32) (result i32)
    (byteset.get "!&*+-/<=>?\5c^|~" (local.get $c)))

  ;; An open literal body is described by $lit and $depth - see
  ;; $exLiteralBody; $lit is nonzero while it is being scanned, and its
  ;; body resumes at $ptr; $iLit and $iDepth hold the
  ;; literal suspended by a `#{` interpolation whose braces $interp counts. $decl is 1 after `def` and 2 after `defmodule`;
  ;; $member is 1 after `.`; $docAttr is 1 after `@doc`, `@moduledoc`, or
  ;; `@typedoc`, whose string is documentation. All are checkpointed.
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
    (local $docAttr i32)
    (local $interp i32)
    (local $lit i32)
    (local $depth i32)
    (local $iLit i32)
    (local $iDepth i32)
    (call $lexEmitLeadingContinuation)
    (block $done
      (loop $next
        ;; an open literal body; every path here leaves its unemitted bytes
        ;; starting at $ptr, as does a chunk boundary
        (if (local.get $lit)
          (then
            (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
            (local.set $status
              (call $exLiteralBody
                (local.get $lit)
                (local.get $depth)
                (local.get $interp)))
            (local.set $depth (i32.shr_u (local.get $status) (i32.const 2)))
            (local.set $status (i32.and (local.get $status) (i32.const 3)))
            (if (i32.eq (local.get $status) (i32.const 2))
              (then
                (local.set $iLit (local.get $lit))
                (local.set $iDepth (local.get $depth))
                (local.set $interp (i32.const 1))
                (local.set $lit (i32.const 0)))
              (else
                ;; status 0 before $end is the line break of a one-line body;
                ;; at $end (an escaped line break) the body goes on
                (if
                  (i32.or
                    (i32.eq (local.get $status) (i32.const 1))
                    (i32.lt_u (global.get $ptr) (global.get $end)))
                  (then (local.set $lit (i32.const 0))))))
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

        ;; strings, charlists, and their `"""` heredocs; a heredoc after
        ;; `@doc` is documentation. The body is scanned at the top of the
        ;; loop.
        (if (i32.or (i32.eq (local.get $c) (i32.const 34)) (i32.eq (local.get $c) (i32.const 39)))
          (then
            (if
              (i32.and
                (i32.eq (local.get $c2) (local.get $c))
                (i32.eq (local.get $c3) (local.get $c)))
              (then
                (local.set $lit (i32.const 9))
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 3))))
              (else
                (local.set $lit (i32.const 1))
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))
            (local.set $lit
              (i32.or
                (local.get $c)
                (i32.shl
                  (i32.or (local.get $lit) (i32.shl (local.get $docAttr) (i32.const 2)))
                  (i32.const 16))))
            (call $emitTok
              (select (enum.get $Token.comment.doc) (enum.get $Token.string) (local.get $docAttr))
              (local.get $lhs)
              (global.get $ptr))
            (local.set $depth (i32.const 0))
            (local.set $docAttr (i32.const 0))
            (br $next)))
        ;; sigils: `~r/.../`, `~s(...)`, `~w[...]`, `~H"""..."""`; a
        ;; lowercase letter interpolates, an uppercase one does not
        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const "~"))
            (i32.and
              (i32.le_u
                (i32.sub (i32.or (local.get $c2) (i32.const 32)) (i32.const "a"))
                (i32.const 25))
              (i32.and
                (i32.gt_u (local.get $c3) (i32.const 32))
                (i32.and
                  (i32.lt_u (local.get $c3) (i32.const 128))
                  (i32.eqz (call $lexIsIdentContinue (local.get $c3)))))))
          (then
            ;; the opener in $p, its closer in $kind, and the flags in $hl
            (local.set $p (local.get $c3))
            (local.set $kind (call $exCloser (local.get $p)))
            (if (i32.eq (local.get $kind) (local.get $p))
              (then (local.set $p (i32.const 0))))
            (local.set $hl
              (i32.or
                (i32.const 2)
                (select
                  (i32.const 1)
                  (i32.const 64)
                  (i32.le_u (i32.sub (local.get $c2) (i32.const "a")) (i32.const 25)))))
            (if (i32.eq (i32.or (local.get $c2) (i32.const 32)) (i32.const "r"))
              (then (local.set $hl (i32.or (local.get $hl) (i32.const 32)))))
            (local.set $hl (i32.or (local.get $hl) (i32.shl (local.get $docAttr) (i32.const 2))))
            (local.set $docAttr (i32.const 0))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 3)))
            (if
              (i32.and
                (i32.eqz (local.get $p))
                (i32.and
                  (i32.or
                    (i32.eq (local.get $kind) (i32.const 34))
                    (i32.eq (local.get $kind) (i32.const 39)))
                  (i32.and
                    (i32.eq (call $templateByte (global.get $ptr)) (local.get $kind))
                    (i32.eq
                      (call $templateByte (i32.add (global.get $ptr) (i32.const 1)))
                      (local.get $kind)))))
              (then
                (local.set $hl (i32.or (local.get $hl) (i32.const 8)))
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))))
            (call $emitTok
              (select
                (enum.get $Token.string.regex)
                (select (enum.get $Token.comment.doc) (enum.get $Token.string) (i32.and (local.get $hl) (i32.const 4)))
                (i32.and (local.get $hl) (i32.const 32)))
              (local.get $lhs)
              (global.get $ptr))
            (local.set $lit
              (i32.or
                (i32.or (local.get $kind) (i32.shl (local.get $p) (i32.const 8)))
                (i32.shl (local.get $hl) (i32.const 16))))
            (local.set $depth (i32.const 0))
            (br $next)))

        ;; atoms: `:name`, `:"quoted"`, `:'quoted'`, `:+`; `::` is a typespec
        ;; operator. A quoted atom is a one-line literal body in the atom
        ;; color, so it keeps escapes and `#{}` interpolation.
        (if
          (i32.and (i32.eq (local.get $c) (i32.const ":")) (i32.ne (local.get $c2) (i32.const ":")))
          (then
            (if (i32.or (i32.eq (local.get $c2) (i32.const 34)) (i32.eq (local.get $c2) (i32.const 39)))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))
                (call $emitTok
                  (enum.get $Token.string.special.symbol)
                  (local.get $lhs)
                  (global.get $ptr))
                (local.set $lit (i32.or (local.get $c2) (i32.const 0x910000)))
                (local.set $depth (i32.const 0))
                (br $next)))
            (if (call $lexIsIdentStart (local.get $c2))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (call $lexScanIdent)
                (local.set $c3 (call $templateByte (global.get $ptr)))
                (if (i32.or (i32.eq (local.get $c3) (i32.const "?")) (i32.eq (local.get $c3) (i32.const "!")))
                  (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))
                (call $emitTok
                  (enum.get $Token.string.special.symbol)
                  (local.get $lhs)
                  (global.get $ptr))
                (br $next)))
            (if (call $exIsOp (local.get $c2))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (block $opDone
                  (loop $op
                    (br_if $opDone (i32.eqz (call $exIsOp (call $templateByte (global.get $ptr)))))
                    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                    (br $op)))
                (call $emitTok
                  (enum.get $Token.string.special.symbol)
                  (local.get $lhs)
                  (global.get $ptr))
                (br $next)))))

        ;; `@attr` module attributes; `@doc` and friends document the next string
        (if
          (i32.and (i32.eq (local.get $c) (i32.const "@")) (call $lexIsIdentStart (local.get $c2)))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $lexScanIdent)
            (local.set $docAttr
              (i32.and
                (i32.ge_u (i32.sub (global.get $ptr) (local.get $lhs)) (i32.const 4))
                (i32.eq
                  (i32.and
                    (i32.load (i32.sub (global.get $ptr) (i32.const 3)))
                    (i32.const 0xffffff))
                  (i32.const "doc"))))
            (if (local.get $docAttr)
              (then
                (local.set $c3 (call $templateByte (call $lexSkipSpaceAt (global.get $ptr))))
                (if
                  (i32.eqz
                    (i32.or
                      (i32.or (i32.eq (local.get $c3) (i32.const 34)) (i32.eq (local.get $c3) (i32.const 39)))
                      (i32.or
                        (i32.eq (local.get $c3) (i32.const "~"))
                        (i32.le_u (local.get $c3) (i32.const 13)))))
                  (then (local.set $docAttr (i32.const 0))))))
            (call $emitTok (enum.get $Token.attribute) (local.get $lhs) (global.get $ptr))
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

        (if (call $lexIsIdentStart (local.get $c))
          (then
            (call $lexScanIdent)
            ;; $c3 holds the byte after the name
            (local.set $c3 (call $templateByte (global.get $ptr)))
            (if (i32.or (i32.eq (local.get $c3) (i32.const "?")) (i32.eq (local.get $c3) (i32.const "!")))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (local.set $c3 (call $templateByte (global.get $ptr)))))
            (local.set $rhs (global.get $ptr))
            (local.set $p (call $lexSkipSpaceAt (local.get $rhs)))
            ;; `key:` in a keyword list is an atom
            (if
              (i32.and
                (i32.eq (local.get $c3) (i32.const ":"))
                (i32.and
                  (i32.ne (call $templateByte (i32.add (local.get $rhs) (i32.const 1))) (i32.const ":"))
                  (i32.eqz (local.get $wasMember))))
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
                                        (call $lexIsIdentStart
                                          (call $templateByte (i32.add (local.get $p) (i32.const 1)))))
                                      (i32.or
                                        (i32.eq (local.get $c2) (i32.const "@"))
                                        (i32.and
                                          (call $lexIsIdentStart (local.get $c2))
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
                        (local.set $depth (local.get $iDepth))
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

        ;; Consume one operator at a time. A run can include the start
        ;; of a bitstring, atom, character or sigil, as in x=<<?#>>.
        (if (byteset.get "!&*+-./:<=>?@\5c^|~" (local.get $c))
          (then
            (global.set $ptr
              (i32.add (local.get $lhs)
                (call $exOperatorSize (local.get $c) (local.get $c2) (local.get $c3))))
            (call $emitTok (enum.get $Token.operator) (local.get $lhs) (global.get $ptr))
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
