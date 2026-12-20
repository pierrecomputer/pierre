(module
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.rustWords 224)
  (memory-region $mem.cairoWords 40)
  (memory-region $mem.rattleWords 88)

  (import "@pierre/wat-tools/common.wat")

  ;; 1 only in $hlCairo, the build's copy of $hlRust for Cairo.
  ;; Guard Cairo-only code in $hlRust with this global. Binaryen
  ;; then drops it from the Rust copy, so Rust keeps its speed.
  (global $rustCairo i32 (i32.const 0))

  ;; 1 only in $hlRattle, the build's copy of $hlRust for Rattle.
  (global $rustRattle i32 (i32.const 0))

  ;; Cairo words that Rust lacks
  (keyword-table $cairoWords $mem.cairoWords $mem.cairoWords+40
    (group $Token.type.builtin
      "felt252" "u128" "u256" "i128" "bytes31" "ContractAddress" "ClassHash" "ByteArray")
    (group $Token.keyword "nopanic" "of"))

  ;; Rattle words that Rust lacks: contract clauses, ghost/pin/asm/final/do-finally,
  ;; and 128-bit integer primitives.
  (keyword-table $rattleWords $mem.rattleWords $mem.rattleWords+88
    (group $Token.type.builtin "i128" "u128")
    (group $Token.keyword.control "do" "finally")
    (group $Token.keyword
      "requires" "ensures" "ghost" "final" "pin" "asm"
      "always" "canceled" "spec" "total_if" "panics_only_if"))

  (func $rustByte (param $p i32) (result i32)
    (select (i32.load8_u (local.get $p)) (i32.const 0) (i32.lt_u (local.get $p) (global.get $end))))

  ;; Decode a UTF-8 codepoint within [$ptr,$end) for Rattle contract symbols.
  ;; Cursor advancement always uses $utf8SpanEnd, including on malformed input.
  (func $rattleCodepoint (param $p i32) (result i32)
    (local $c i32)
    (local.set $c (call $rustByte (local.get $p)))
    (if (i32.lt_u (local.get $c) (i32.const 0xc0)) (then (return (local.get $c))))
    (if (i32.lt_u (local.get $c) (i32.const 0xe0))
      (then
        (return
          (i32.or
            (i32.shl (i32.and (local.get $c) (i32.const 31)) (i32.const 6))
            (i32.and (call $rustByte (i32.add (local.get $p) (i32.const 1))) (i32.const 63))))))
    (if (i32.lt_u (local.get $c) (i32.const 0xf0))
      (then
        (return
          (i32.or
            (i32.or
              (i32.shl (i32.and (local.get $c) (i32.const 15)) (i32.const 12))
              (i32.shl
                (i32.and (call $rustByte (i32.add (local.get $p) (i32.const 1))) (i32.const 63))
                (i32.const 6)))
            (i32.and (call $rustByte (i32.add (local.get $p) (i32.const 2))) (i32.const 63))))))
    (i32.or
      (i32.or
        (i32.shl (i32.and (local.get $c) (i32.const 7)) (i32.const 18))
        (i32.shl
          (i32.and (call $rustByte (i32.add (local.get $p) (i32.const 1))) (i32.const 63))
          (i32.const 12)))
      (i32.or
        (i32.shl
          (i32.and (call $rustByte (i32.add (local.get $p) (i32.const 2))) (i32.const 63))
          (i32.const 6))
        (i32.and (call $rustByte (i32.add (local.get $p) (i32.const 3))) (i32.const 63)))))

  ;; Classify Unicode symbols that appear in Rattle's embedded AnTT contracts.
  (func $rattleUnicodeKind (param $cp i32) (result i32)
    ;; ℕ, ℤ: mathematical integer types
    (if (i32.or (i32.eq (local.get $cp) (i32.const 0x2115)) (i32.eq (local.get $cp) (i32.const 0x2124)))
      (then (return (enum.get $Token.type.builtin))))
    ;; ⊤, ⊥: truth/falsity propositions
    (if (i32.or (i32.eq (local.get $cp) (i32.const 0x22a4)) (i32.eq (local.get $cp) (i32.const 0x22a5)))
      (then (return (enum.get $Token.constant))))
    ;; λ, ∀, ∃: binders/quantifiers
    (if
      (i32.or
        (i32.eq (local.get $cp) (i32.const 0x03bb))
        (i32.or (i32.eq (local.get $cp) (i32.const 0x2200)) (i32.eq (local.get $cp) (i32.const 0x2203))))
      (then (return (enum.get $Token.keyword.operator))))
    ;; « », ⟨ ⟩, ⦃ ⦄: escaped-name and implicit/tuple brackets
    (if
      (i32.or
        (i32.or (i32.eq (local.get $cp) (i32.const 0x00ab)) (i32.eq (local.get $cp) (i32.const 0x00bb)))
        (i32.or
          (i32.or (i32.eq (local.get $cp) (i32.const 0x27e8)) (i32.eq (local.get $cp) (i32.const 0x27e9)))
          (i32.or (i32.eq (local.get $cp) (i32.const 0x2983)) (i32.eq (local.get $cp) (i32.const 0x2984)))))
      (then (return (enum.get $Token.punctuation.bracket))))
    ;; ¬ × ← → ↔ ↦ ∙ ∷ ≡ ≢ ≤ ≥ ⊎ ◌: AnTT contract operators
    (if
      (i32.or
        (i32.or (i32.eq (local.get $cp) (i32.const 0x00ac)) (i32.eq (local.get $cp) (i32.const 0x00d7)))
        (i32.or
          (i32.or (i32.eq (local.get $cp) (i32.const 0x2190)) (i32.eq (local.get $cp) (i32.const 0x2192)))
          (i32.or
            (i32.or (i32.eq (local.get $cp) (i32.const 0x2194)) (i32.eq (local.get $cp) (i32.const 0x21a6)))
            (i32.or
              (i32.or (i32.eq (local.get $cp) (i32.const 0x2219)) (i32.eq (local.get $cp) (i32.const 0x2237)))
              (i32.or
                (i32.or (i32.eq (local.get $cp) (i32.const 0x2261)) (i32.eq (local.get $cp) (i32.const 0x2262)))
                (i32.or
                  (i32.or (i32.eq (local.get $cp) (i32.const 0x2264)) (i32.eq (local.get $cp) (i32.const 0x2265)))
                  (i32.or (i32.eq (local.get $cp) (i32.const 0x228e)) (i32.eq (local.get $cp) (i32.const 0x25cc)))))))))
      (then (return (enum.get $Token.operator))))
    (enum.get $Token.none))

  ;; Scan a Rattle identifier, stopping before Unicode contract symbols (`≡`, `→`, `»`, ...)
  ;; so adjacent expressions like `«data»` or `x≡y` stay split cleanly.
  (func $rattleScanIdent
    (local $c i32)
    (block $done
      (loop $scan
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (if (i32.ge_u (local.get $c) (i32.const 0x80))
          (then
            (br_if $done
              (i32.ne
                (call $rattleUnicodeKind (call $rattleCodepoint (global.get $ptr)))
                (enum.get $Token.none)))
            (global.set $ptr
              (call $utf8SpanEnd (i32.add (global.get $ptr) (i32.const 1)) (global.get $end)))
            (br $scan)))
        (br_if $done (i32.eqz (call $lexIsIdentContinue (local.get $c))))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (br $scan))))

  ;; Scan a Rattle numeric literal without consuming non-ASCII bytes, so compact
  ;; contract expressions like `0≤n`, `0≡0→⊤`, or `0x2a_u128≡42` stop at the symbol.
  (func $rattleScanNumber
    (local $hex i32)
    (local $c i32)
    (local $next i32)
    (local $prev i32)
    (local.set $hex
      (i32.and
        (i32.lt_u (i32.add (global.get $ptr) (i32.const 1)) (global.get $end))
        (i32.eq (i32.or (i32.load16_u (global.get $ptr)) (i32.const 0x2000)) (i32.const "0x"))))
    (block $done
      (loop $l
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (if
          (i32.and (i32.lt_u (local.get $c) (i32.const 0x80)) (call $lexIsIdentContinue (local.get $c)))
          (then
            (local.set $prev (local.get $c))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (br $l)))
        (if (i32.eq (local.get $c) (i32.const "."))
          (then
            (local.set $next (call $rustByte (i32.add (global.get $ptr) (i32.const 1))))
            (br_if $done (i32.eqz (call $lexIsDigit (local.get $next))))
            (local.set $prev (local.get $c))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (br $l)))
        (if
          (i32.and
            (i32.or (i32.eq (local.get $c) (i32.const "+")) (i32.eq (local.get $c) (i32.const "-")))
            (i32.or
              (i32.and
                (i32.eqz (local.get $hex))
                (i32.eq (i32.or (local.get $prev) (i32.const 32)) (i32.const "e")))
              (i32.eq (i32.or (local.get $prev) (i32.const 32)) (i32.const "p"))))
          (then
            (local.set $prev (local.get $c))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (br $l)))
        (br $done))))

  ;; `where` is absent on purpose: the table hash sees only the first two
  ;; bytes, the last byte, and the length, which are identical for `while`,
  ;; so the two words can never share a table and `where` is matched
  ;; directly in $hlRust.
  (keyword-table $rustWords $mem.rustWords $mem.rustWords+224
    (group $Token.keyword.declaration+256 "fn") ;; 1: declaration, next name is a function
    (group $Token.keyword.declaration+512 ;; 2: declaration, next name is a type
      "mod" "type" "enum" "trait" "union" "struct")
    (group $Token.keyword.import "use" "crate" "super" "extern") ;; 3: import
    (group $Token.keyword.control ;; 4: control
      "if" "for" "else" "loop" "await" "break" "match" "while" "return" "continue")
    (group $Token.keyword.declaration "let" "impl" "const" "static") ;; 5: declaration
    (group $Token.keyword "dyn" "mut" "pub" "ref" "move" "async" "unsafe") ;; 6: bare keywords
    (group $Token.keyword.operator "as" "in") ;; 7: word operators
    (group $Token.type.builtin ;; 8: primitive types
      "i8" "u8" "i16" "u16" "i32" "u32" "i64" "u64" "f32" "f64" "str" "bool" "char" "isize" "usize")
    (group $Token.boolean "true" "false") ;; 9: booleans
    (group $Token.variable.special "self" "Self")) ;; 10: the receiver value and its type spelling

  ;; The opener of a raw string at $ptr - the `r`/`br`/`cr` prefix of
  ;; $prefix bytes, the hashes, and the quote - emitted as string. Returns 0
  ;; with $ptr unmoved when no quote follows the hashes, -2 with $ptr past the
  ;; `r#` of a raw identifier, else the hash count plus one: $hlRust keeps that in a checkpointed local while the body is
  ;; open, so a body crossing a chunk boundary resumes from the local rather
  ;; than from the 32-byte stream delimiter, which cannot hold long hash runs.
  (func $rustRawOpen (param $prefix i32) (result i32)
    (local $p i32)
    (local.set $p (i32.add (global.get $ptr) (local.get $prefix)))
    (block $done
      (loop $hash
        (br_if $done (i32.ne (call $rustByte (local.get $p)) (i32.const "#")))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $hash)))
    (if (i32.ne (call $rustByte (local.get $p)) (i32.const 34))
      (then
        (if
          (i32.and
            (i32.eq (local.get $p) (i32.add (global.get $ptr) (i32.const 2)))
            (i32.eq (local.get $prefix) (i32.const 1)))
          (then
            (if (call $lexIsIdentStart (call $rustByte (local.get $p)))
              (then
                (global.set $ptr (local.get $p))
                (return (i32.const -2))))))
        (return (i32.const 0))))
    ;; the quote is below $end, so the cursor lands at most on $end
    (local.set $p (i32.add (local.get $p) (i32.const 1)))
    (call $emitTok (enum.get $Token.string) (global.get $ptr) (local.get $p))
    (local.set $prefix (i32.sub (i32.sub (local.get $p) (global.get $ptr)) (local.get $prefix)))
    (global.set $ptr (local.get $p))
    (local.get $prefix))

  ;; Advance $ptr through a raw string body to just past its closing quote
  ;; and $hashes hashes, or to $end: hop between quotes with SIMD and count
  ;; hashes only at each candidate. Returns 1 when the body closed.
  (func $rustRawBody (param $hashes i32) (result i32)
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
            (br_if $matchDone (i32.ne (call $rustByte (local.get $q)) (i32.const "#")))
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

  ;; Bytes from $seg are not yet emitted. Returns 1 after the closing quote.
  (func $rustStringBody (param $quote i32) (param $seg i32) (result i32)
    (local $c i32)
    (local $e i32)
    (local $closed i32)
    (block $done
      (loop $l
        (global.set $ptr
          (call $scanFindSpecial
            (global.get $ptr)
            (global.get $end)
            (local.get $quote)
            (i32.const 1)
            (i32.eq (local.get $quote) (i32.const 39))))
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (if (i32.eq (local.get $c) (local.get $quote))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (local.set $closed (i32.const 1))
            (br $done)))
        (br_if $done (i32.ne (local.get $c) (i32.const 92)))
        (local.set $c (call $rustByte (i32.add (global.get $ptr) (i32.const 1))))
        (if
          (i32.and
            (i32.eq (local.get $quote) (i32.const 39))
            (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13))))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (br $done)))
        (call $emitTok (enum.get $Token.string) (local.get $seg) (global.get $ptr))
        (local.set $e (i32.add (global.get $ptr) (i32.const 2)))
        (if (i32.eq (local.get $c) (i32.const "x"))
          (then (local.set $e (call $scanHexRun (local.get $e) (i32.const 2))))
          (else
            (if
              (i32.and
                (i32.eq (local.get $c) (i32.const "u"))
                (i32.eq (call $rustByte (local.get $e)) (i32.const "{")))
              (then
                (local.set $e
                  (call $scanHexRun (i32.add (local.get $e) (i32.const 1)) (i32.const 6)))
                (if (i32.eq (call $rustByte (local.get $e)) (i32.const "}"))
                  (then (local.set $e (i32.add (local.get $e) (i32.const 1))))))
              (else (local.set $e (call $lexEscapeEnd (global.get $ptr)))))))
        (call $emitTok (enum.get $Token.string.escape) (global.get $ptr) (local.get $e))
        (global.set $ptr (local.get $e))
        (local.set $seg (local.get $e))
        (br $l)))
    (call $emitTok (enum.get $Token.string) (local.get $seg) (global.get $ptr))
    (local.get $closed))

  (func $rustIsOp (param $c i32) (result i32)
    (byteset.get "!%&*+-/<=>^|" (local.get $c)))

  (func $hlRust
    (local $c i32)
    (local $c2 i32)
    (local $c3 i32)
    (local $gap i32)
    (local $lhs i32)
    (local $rhs i32)
    (local $p i32)
    (local $pc i32)
    (local $kind i32)
    (local $hl i32)
    (local $expect i32)
    (local $member i32)
    (local $attr i32)
    (local $rawOpen i32)
    (call $lexEmitLeadingContinuation)
    (block $done
      (loop $next
        ;; a string body left open by the previous chunk: $rawOpen is -1 for
        ;; a `"` string, else the raw string's hash count plus one
        (if
          (i32.and
            (i32.ne (local.get $rawOpen) (i32.const 0))
            (i32.lt_u (global.get $ptr) (global.get $end)))
          (then
            (local.set $lhs (global.get $ptr))
            (if (i32.lt_s (local.get $rawOpen) (i32.const 0))
              (then
                (if (call $rustStringBody (i32.const 34) (local.get $lhs))
                  (then (local.set $rawOpen (i32.const 0)))))
              (else
                (if (call $rustRawBody (i32.sub (local.get $rawOpen) (i32.const 1)))
                  (then (local.set $rawOpen (i32.const 0))))
                (call $emitTok (enum.get $Token.string) (local.get $lhs) (global.get $ptr))))
            (br $next)))

        ;; token tails: $opTok leaves parameter position, and $tok emits
        ;; [$lhs,$ptr) as $hl and clears $member and $expect
        (block $tok
        (block $opTok
        (local.set $gap (global.get $ptr))
        (call $scanWhitespace)
        (call $emitGap (local.get $gap) (global.get $ptr))
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $lhs (global.get $ptr))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (local.set $c2 (call $rustByte (i32.add (global.get $ptr) (i32.const 1))))
        (local.set $c3 (call $rustByte (i32.add (global.get $ptr) (i32.const 2))))

        ;; `//` and nesting `/*` comments; `///`, `//!`, `/**`, and `/*!` are
        ;; doc comments, but `////`, `/***`, and `/**/` are not
        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const "/"))
            (i32.or (i32.eq (local.get $c2) (i32.const "/")) (i32.eq (local.get $c2) (i32.const "*"))))
          (then
            (local.set $p (call $rustByte (i32.add (global.get $ptr) (i32.const 3))))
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
              (else
                (call $lexNestedBlockComment (i32.const "/*") (i32.const "*/") (local.get $hl))))
            (br $next)))

        ;; a raw string prefix: `r` is one byte, `br` and `cr` two
        (local.set $p
          (select
            (i32.const 1)
            (i32.shl
              (i32.and
                (i32.or (i32.eq (local.get $c) (i32.const "b")) (i32.eq (local.get $c) (i32.const "c")))
                (i32.eq (local.get $c2) (i32.const "r")))
              (i32.const 1))
            (i32.eq (local.get $c) (i32.const "r"))))
        (if (local.get $p)
          (then
            (local.set $rawOpen (call $rustRawOpen (local.get $p)))
            (if (local.get $rawOpen)
              (then
                (if (i32.ne (local.get $rawOpen) (i32.const -2))
                  (then
                    (local.set $member (i32.const 0))
                    (br $next)))
                (local.set $rawOpen (i32.const 0))
                (local.set $c (i32.load8_u (global.get $ptr)))))))

        (block $noStr
        (block $str
        (if
          (i32.and
            (i32.or (i32.eq (local.get $c) (i32.const "b")) (i32.eq (local.get $c) (i32.const "c")))
            (i32.or
              (i32.eq (local.get $c2) (i32.const 34))
              (i32.eq (local.get $c2) (i32.const 39))))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok (enum.get $Token.string) (local.get $lhs) (global.get $ptr))
            (local.set $lhs (global.get $ptr))
            (local.set $p (local.get $c2))
            (br $str)))
        (if (i32.eq (local.get $c) (i32.const 34))
          (then
            (local.set $p (i32.const 34))
            (br $str)))
        (if (i32.eq (local.get $c) (i32.const 39))
          (then
            ;; Cairo has no lifetimes: `'bad value'` is a short string
            (if (global.get $rustCairo)
              (then
                (local.set $p (i32.const 39))
                (br $str)))
            (local.set $p (i32.add (global.get $ptr) (i32.const 1)))
            (block $lifeDone
              (loop $life
                (local.set $pc (call $rustByte (local.get $p)))
                (if (i32.and (global.get $rustRattle) (i32.ge_u (local.get $pc) (i32.const 0x80)))
                  (then
                    (br_if $lifeDone
                      (i32.ne
                        (call $rattleUnicodeKind (call $rattleCodepoint (local.get $p)))
                        (enum.get $Token.none)))
                    (local.set $p
                      (call $utf8SpanEnd (i32.add (local.get $p) (i32.const 1)) (global.get $end)))
                    (br $life)))
                (br_if $lifeDone (i32.eqz (call $lexIsIdentContinue (local.get $pc))))
                (local.set $p (i32.add (local.get $p) (i32.const 1)))
                (br $life)))
            (if
              (i32.and
                (i32.gt_u (local.get $p) (i32.add (global.get $ptr) (i32.const 1)))
                (i32.ne (call $rustByte (local.get $p)) (i32.const 39)))
              (then
                (global.set $ptr (local.get $p))
                (call $emitTok (enum.get $Token.label) (local.get $lhs) (global.get $ptr))
                (local.set $member (i32.const 0))
                (br $next)))
            (local.set $p (i32.const 39))
            (br $str)))
        (br $noStr))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (local.set $rawOpen
          (i32.sub
            (i32.const 0)
            (i32.and
              (i32.eq (local.get $p) (i32.const 34))
              (i32.eqz (call $rustStringBody (local.get $p) (local.get $lhs))))))
        (local.set $member (i32.const 0))
        (br $next))

        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const "#"))
            (i32.or
              (i32.eq (local.get $c2) (i32.const "["))
              (i32.and
                (i32.eq (local.get $c2) (i32.const "!"))
                (i32.eq (local.get $c3) (i32.const "[")))))
          (then
            (global.set $ptr
              (i32.add
                (global.get $ptr)
                (select (i32.const 2) (i32.const 1) (i32.eq (local.get $c2) (i32.const "!")))))
            (call $emitTok (enum.get $Token.attribute) (local.get $lhs) (global.get $ptr))
            (local.set $attr (i32.const 1))
            (br $next)))

        (if (i32.and (global.get $rustRattle) (i32.ge_u (local.get $c) (i32.const 0x80)))
          (then
            (local.set $hl (call $rattleUnicodeKind (call $rattleCodepoint (local.get $lhs))))
            (if (i32.ne (local.get $hl) (enum.get $Token.none))
              (then
                (global.set $ptr
                  (call $utf8SpanEnd (i32.add (local.get $lhs) (i32.const 1)) (global.get $end)))
                (br $tok)))))

        (if (call $lexIsIdentStart (local.get $c))
          (then
            ;; a pending fn head outside its type parameters expects only the
            ;; opening paren; any other identifier here is stale context
            (if (i32.and (global.get $sigFnPend) (i32.eqz (global.get $sigFnAngle)))
              (then (global.set $sigFnPend (i32.const 0))))
            (if (global.get $rustRattle)
              (then (call $rattleScanIdent))
              (else (call $lexScanIdent)))
            (local.set $rhs (global.get $ptr))
            (if (local.get $attr)
              (then
                (local.set $hl (enum.get $Token.attribute))
                (local.set $attr
                  (i32.and
                    (i32.lt_u (i32.add (local.get $rhs) (i32.const 1)) (global.get $end))
                    (i32.eq (i32.load16_u (local.get $rhs)) (i32.const "::")))))
              (else
                ;; Token in the low byte; bit 8 expects a function name and
                ;; bit 9 a type. Keep this lookup inline; a shared
                ;; helper has two callers with $hlCairo, and Binaryen then
                ;; stops inlining it into $hlRust.
                (local.set $kind
                  (block $word (result i32)
                    (local.set $kind
                      (keyword-table.value $rustWords (local.get $lhs) (local.get $rhs)))
                    (if (i32.eq (local.get $kind) (i32.const -1))
                      (then
                        (if (global.get $rustCairo)
                          (then
                            (local.set $kind
                              (keyword-table.value $cairoWords (local.get $lhs) (local.get $rhs)))))
                        (if (global.get $rustRattle)
                          (then
                            (local.set $kind
                              (keyword-table.value $rattleWords (local.get $lhs) (local.get $rhs)))))
                        ;; the one word the table cannot hold; the wide load
                        ;; stays inside the input slack, as in the table's
                        ;; own compare
                        (drop
                          (br_if $word
                            (enum.get $Token.keyword)
                            (i32.and
                              (i32.eq (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 5))
                              (i64.eq
                                (i64.and (i64.load (local.get $lhs)) (i64.const 0xffffffffff))
                                (i64.const "where")))))))
                    (local.get $kind)))
                (if (i32.ge_s (local.get $kind) (i32.const 0))
                  (then
                    (local.set $hl (i32.and (local.get $kind) (i32.const 255)))
                    (if (i32.shr_u (local.get $kind) (i32.const 8))
                      (then (local.set $expect (i32.shr_u (local.get $kind) (i32.const 8))))))
                  (else
                    (local.set $p (call $lexSkipSpaceAt (local.get $rhs)))
                    (local.set $pc (call $rustByte (local.get $p)))
                    (if (local.get $expect)
                      (then
                        (local.set $hl
                          (select
                            (enum.get $Token.function.definition)
                            (enum.get $Token.type)
                            (i32.eq (local.get $expect) (i32.const 1))))
                        ;; an fn name arms the parameter machine for the paren
                        ;; after its optional type-parameter angles
                        (if (i32.eq (local.get $expect) (i32.const 1))
                          (then
                            (global.set $sigFnPend (i32.const 1))
                            (global.set $sigFnAngle (i32.const 0))))
                        (local.set $expect (i32.const 0)))
                      (else
                        ;; a macro name ends in `!`, but `a != b` is an operator
                        (if
                          (i32.and
                            (i32.eq (local.get $pc) (i32.const "!"))
                            (i32.ne
                              (call $rustByte (i32.add (local.get $p) (i32.const 1)))
                              (i32.const "=")))
                          (then (local.set $hl (enum.get $Token.function)))
                          (else
                            ;; a call after `.` is a method; after `::` it is
                            ;; a path to a plain function
                            (if (i32.eq (local.get $pc) (i32.const "("))
                              (then
                                (local.set $hl
                                  (select
                                    (enum.get $Token.function.method)
                                    (enum.get $Token.function)
                                    (i32.eq (local.get $member) (i32.const 1))))
                                (local.set $hl
                                  (select
                                    (enum.get $Token.punctuation.special)
                                    (local.get $hl)
                                    (i32.eq (i32.load16_u (local.get $lhs)) (i32.const "$(")))))
                              (else
                                (if (local.get $member)
                                  (then
                                    ;; after `::` a capitalised name is a type
                                    ;; - or a SCREAMING_CASE constant - rather
                                    ;; than a field; after `.` it is a field
                                    (if
                                      (i32.and
                                        (i32.eq (local.get $member) (i32.const 2))
                                        (i32.le_u
                                          (i32.sub (local.get $c) (i32.const "A"))
                                          (i32.const 25)))
                                      (then
                                        (local.set $hl
                                          (select
                                            (enum.get $Token.constant)
                                            (enum.get $Token.type)
                                            (call $lexIsConstCase
                                              (local.get $lhs)
                                              (local.get $rhs)))))
                                      (else (local.set $hl (enum.get $Token.property)))))
                                  (else
                                    ;; a name in parameter position at the top
                                    ;; level of a marked fn list with a `:`
                                    ;; annotation ahead - never `::` - is a
                                    ;; parameter (Zed's parameter capture)
                                    (if
                                      (i32.and
                                        (i32.and (call $sigActive) (global.get $sigPattern))
                                        (i32.and
                                          (i32.eqz (global.get $sigObscure))
                                          (i32.and
                                            (i32.eq (local.get $pc) (i32.const ":"))
                                            (i32.ne
                                              (call $rustByte
                                                (i32.add (local.get $p) (i32.const 1)))
                                              (i32.const ":")))))
                                      (then (local.set $hl (enum.get $Token.variable.parameter)))
                                      (else
                                        (if (call $lexIsConstCase (local.get $lhs) (local.get $rhs))
                                          (then (local.set $hl (enum.get $Token.constant)))
                                          (else
                                            (if
                                              (i32.le_u
                                                (i32.sub (local.get $c) (i32.const "A"))
                                                (i32.const 25))
                                              (then (local.set $hl (enum.get $Token.type)))
                                              (else
                                                (local.set $hl
                                                  (enum.get $Token.variable))))))))))))))))
                    ;; a lowercase segment glued to `::` names a module:
                    ;; `std::fs::read`, `use std::collections::HashMap`,
                    ;; `impl fmt::Display`. A capitalised one stays a type,
                    ;; and `collect::<T>` is a turbofish, not a path
                    (if
                      (i32.and
                        (i32.lt_u (i32.add (local.get $rhs) (i32.const 1)) (global.get $end))
                        (i32.eq (i32.load16_u (local.get $rhs)) (i32.const "::")))
                      (then
                        (if
                          (i32.ne
                            (call $rustByte (i32.add (local.get $rhs) (i32.const 2)))
                            (i32.const "<"))
                          (then
                            (if
                              (i32.gt_u
                                (i32.sub (local.get $c) (i32.const "A"))
                                (i32.const 25))
                              (then (local.set $hl (enum.get $Token.namespace)))))
                          (else
                            (if (i32.eq (local.get $hl) (enum.get $Token.property))
                              (then
                                (local.set $hl
                                  (select
                                    (enum.get $Token.function.method)
                                    (enum.get $Token.function)
                                    (i32.eq (local.get $member) (i32.const 1))))))))))))))
            (call $emitTok (local.get $hl) (local.get $lhs) (local.get $rhs))
            ;; only a `mut` binding modifier keeps the next name in position
            (global.set $sigPattern
              (i32.and
                (global.get $sigPattern)
                (i32.and
                  (i32.eq (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 3))
                  (i32.eq
                    (i32.and (i32.load (local.get $lhs)) (i32.const 0xffffff))
                    (i32.const "mut")))))
            (local.set $member (i32.const 0))
            (br $next)))

        ;; a declaration keyword names only the identifier right after it;
        ;; any other token below - `fn(i32)` types, punctuation, operators -
        ;; drops the pending capture so it cannot leak onto a later name
        ;; Rust has no `.5` floats, so a `.` always reaches the delimiter
        ;; below, and after it a tuple index `pair.0`, `x.0.1` is just its
        ;; digits: the next `.` is another field access, not a fraction
        (if (call $lexIsDigit (local.get $c))
          (then
            (if (i32.eq (local.get $member) (i32.const 1))
              (then
                (block $indexDone
                  (loop $index
                    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                    (br_if $index (call $lexIsDigit (call $rustByte (global.get $ptr)))))))
              (else
                (if (global.get $rustRattle)
                  (then (call $rattleScanNumber))
                  (else (call $lexScanNumber)))))
            (local.set $hl (enum.get $Token.number))
            (br $tok)))

        (if (byteset.get "()[]{}" (local.get $c))
          (then
            ;; parameter machine: a paren may open the armed fn list and puts
            ;; the next name in parameter position; other brackets inside a
            ;; marked list obscure its top level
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
                      (then
                        (global.set $sigParens (i32.sub (global.get $sigParens) (i32.const 1))))))
                  (else
                    (if (i32.and (global.get $sigFnPend) (i32.eqz (global.get $sigFnAngle)))
                      (then (global.set $sigFnPend (i32.const 0))))
                    (if (call $sigActive)
                      (then
                        (if
                          (i32.or
                            (i32.eq (local.get $c) (i32.const "["))
                            (i32.eq (local.get $c) (i32.const "{")))
                          (then
                            (global.set $sigObscure
                              (i32.add (global.get $sigObscure) (i32.const 1))))
                          (else
                            (if (i32.gt_u (global.get $sigObscure) (i32.const 0))
                              (then
                                (global.set $sigObscure
                                  (i32.sub (global.get $sigObscure) (i32.const 1)))))))))))))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok (enum.get $Token.punctuation.bracket) (local.get $lhs) (global.get $ptr))
            (if (i32.eqz (local.get $attr))
              (then (local.set $member (i32.const 0))))
            (local.set $expect (i32.const 0))
            (br $next)))
        (if (i32.or (i32.eq (local.get $c) (i32.const ",")) (i32.eq (local.get $c) (i32.const ";")))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            ;; a comma returns to parameter position; a top-level `;` proves
            ;; the marked list was not a parameter list after all
            (global.set $sigPattern (i32.eq (local.get $c) (i32.const ",")))
            (if
              (i32.and
                (i32.eq (local.get $c) (i32.const ";"))
                (i32.and (call $sigActive) (i32.eqz (global.get $sigObscure))))
              (then (call $sigUnmark)))
            (local.set $hl (enum.get $Token.punctuation.delimiter))
            (br $tok)))
        (if (i32.eq (local.get $c) (i32.const ":"))
          (then
            (global.set $ptr
              (i32.add
                (global.get $ptr)
                (select (i32.const 2) (i32.const 1) (i32.eq (local.get $c2) (i32.const ":")))))
            (call $emitTok
              (enum.get $Token.punctuation.delimiter)
              (local.get $lhs)
              (global.get $ptr))
            ;; `::` puts the next name in path position, two, as opposed to
            ;; the field position, one, after `.`
            (local.set $member
              (select (i32.const 2) (i32.const 0) (i32.eq (local.get $c2) (i32.const ":"))))
            (local.set $expect (i32.const 0))
            (global.set $sigPattern (i32.const 0))
            (br $next)))
        (if (i32.eq (local.get $c) (i32.const "."))
          (then
            (global.set $ptr
              (i32.add
                (global.get $ptr)
                (select (i32.const 2) (i32.const 1) (i32.eq (local.get $c2) (i32.const ".")))))
            (if
              (i32.and
                (i32.eq (local.get $c2) (i32.const "."))
                (i32.eq (call $rustByte (global.get $ptr)) (i32.const "=")))
              (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))
            (call $emitTok
              (select
                (enum.get $Token.operator)
                (enum.get $Token.punctuation.delimiter)
                (i32.eq (local.get $c2) (i32.const ".")))
              (local.get $lhs)
              (global.get $ptr))
            (local.set $member (i32.ne (local.get $c2) (i32.const ".")))
            (local.set $expect (i32.const 0))
            (global.set $sigPattern (i32.const 0))
            (br $next)))

        (if (call $rustIsOp (local.get $c))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (if
              (i32.or
                (i32.eq (local.get $c2) (i32.const "="))
                (i32.and
                  (i32.eq (local.get $c) (local.get $c2))
                  (i32.or
                    (i32.eq (local.get $c) (i32.const "&"))
                    (i32.or
                      (i32.eq (local.get $c) (i32.const "|"))
                      (i32.or
                        (i32.eq (local.get $c) (i32.const "<"))
                        (i32.eq (local.get $c) (i32.const ">")))))))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (if
                  (i32.and
                    (i32.or
                      (i32.eq (local.get $c) (i32.const "<"))
                      (i32.eq (local.get $c) (i32.const ">")))
                    (i32.eq (call $rustByte (global.get $ptr)) (i32.const "=")))
                  (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))))
            ;; a pending fn head rides `<`/`>` type-parameter operators
            (if (global.get $sigFnPend)
              (then (call $sigAngleOps (local.get $lhs) (global.get $ptr))))
            (local.set $hl (enum.get $Token.operator))
            (br $opTok)))

        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        ;; Cairo `@T` snapshots
        (local.set $hl
          (select
            (enum.get $Token.operator)
            (enum.get $Token.none)
            (i32.and (global.get $rustCairo) (i32.eq (local.get $c) (i32.const "@")))))
        (br $tok))
        (global.set $sigPattern (i32.const 0)))
        (call $emitTok (local.get $hl) (local.get $lhs) (global.get $ptr))
        (local.set $member (i32.const 0))
        (local.set $expect (i32.const 0))
        (br $next))))

  (func-variant $hlCairo $hlRust (global $rustCairo 1))
  (func-variant $hlRattle $hlRust (global $rustRattle 1))
)
