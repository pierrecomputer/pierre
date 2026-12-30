(module
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.rustWords 224)
  (memory-region $mem.cairoWords 40)
  (memory-region $mem.rattleWords 40)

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

  ;; Hard Rattle keywords (`keyword.rt`) and 128-bit integer builtins.
  ;; Bit 10 (+1024) arms embedded AnTT `{ ... }` mode for contract/ghost headers.
  ;; Bit 11 (+2048) marks a word that only starts a contract clause, so more
  ;; clauses may follow it; `ghost` also opens ghost blocks in ordinary code.
  ;; Contextual words (`asm`, `pin`, `finally`, `always`, `canceled`, `spec`,
  ;; `total_if`, `panics_only_if`) are checked in context by `$rattleContextualWord`.
  (keyword-table $rattleWords $mem.rattleWords $mem.rattleWords+40
    (group $Token.type.builtin "i128" "u128")
    (group $Token.keyword.control "do")
    (group $Token.keyword "final")
    (group $Token.keyword+3072 "requires" "ensures")
    (group $Token.keyword+1024 "ghost"))

  (func $rustByte (param $p i32) (result i32)
    (select (i32.load8_u (local.get $p)) (i32.const 0) (i32.lt_u (local.get $p) (global.get $end))))

  ;; Decode a valid UTF-8 codepoint at `$p` within `[$ptr,$end)`, or return 0
  ;; on malformed/truncated UTF-8 so invalid bytes never manufacture symbols.
  ;; Besides the continuation-byte top bits, this checks the second-byte range
  ;; of the leads `E0`, `ED`, `F0` and `F4`: without it the overlong `E0 82 AB`
  ;; would decode to U+00AB and open an escaped name.
  (func $rattleCodepoint (param $p i32) (result i32)
    (local $c i32)
    (local $b1 i32)
    (local $b2 i32)
    (local $b3 i32)
    (local.set $c (call $rustByte (local.get $p)))
    (if (i32.lt_u (local.get $c) (i32.const 0x80)) (then (return (local.get $c))))
    (if (i32.lt_u (local.get $c) (i32.const 0xc2)) (then (return (i32.const 0))))
    (if (i32.lt_u (local.get $c) (i32.const 0xe0))
      (then
        (if (i32.gt_u (i32.add (local.get $p) (i32.const 2)) (global.get $end))
          (then (return (i32.const 0))))
        (local.set $b1 (i32.load8_u (i32.add (local.get $p) (i32.const 1))))
        (if (i32.ne (i32.and (local.get $b1) (i32.const 0xc0)) (i32.const 0x80))
          (then (return (i32.const 0))))
        (return
          (i32.or
            (i32.shl (i32.and (local.get $c) (i32.const 31)) (i32.const 6))
            (i32.and (local.get $b1) (i32.const 63))))))
    (if (i32.lt_u (local.get $c) (i32.const 0xf0))
      (then
        (if (i32.gt_u (i32.add (local.get $p) (i32.const 3)) (global.get $end))
          (then (return (i32.const 0))))
        (local.set $b1 (i32.load8_u (i32.add (local.get $p) (i32.const 1))))
        (local.set $b2 (i32.load8_u (i32.add (local.get $p) (i32.const 2))))
        (if
          (i32.or
            (i32.ne (i32.and (local.get $b1) (i32.const 0xc0)) (i32.const 0x80))
            (i32.ne (i32.and (local.get $b2) (i32.const 0xc0)) (i32.const 0x80)))
          (then (return (i32.const 0))))
        ;; `E0 80..9F` is an overlong form of a shorter sequence and `ED A0..BF`
        ;; a surrogate; neither is UTF-8.
        (if
          (i32.or
            (i32.and (i32.eq (local.get $c) (i32.const 0xe0)) (i32.lt_u (local.get $b1) (i32.const 0xa0)))
            (i32.and (i32.eq (local.get $c) (i32.const 0xed)) (i32.ge_u (local.get $b1) (i32.const 0xa0))))
          (then (return (i32.const 0))))
        (return
          (i32.or
            (i32.or
              (i32.shl (i32.and (local.get $c) (i32.const 15)) (i32.const 12))
              (i32.shl (i32.and (local.get $b1) (i32.const 63)) (i32.const 6)))
            (i32.and (local.get $b2) (i32.const 63))))))
    (if
      (i32.or
        (i32.gt_u (local.get $c) (i32.const 0xf4))
        (i32.gt_u (i32.add (local.get $p) (i32.const 4)) (global.get $end)))
      (then (return (i32.const 0))))
    (local.set $b1 (i32.load8_u (i32.add (local.get $p) (i32.const 1))))
    (local.set $b2 (i32.load8_u (i32.add (local.get $p) (i32.const 2))))
    (local.set $b3 (i32.load8_u (i32.add (local.get $p) (i32.const 3))))
    (if
      (i32.or
        (i32.ne (i32.and (local.get $b1) (i32.const 0xc0)) (i32.const 0x80))
        (i32.or
          (i32.ne (i32.and (local.get $b2) (i32.const 0xc0)) (i32.const 0x80))
          (i32.ne (i32.and (local.get $b3) (i32.const 0xc0)) (i32.const 0x80))))
      (then (return (i32.const 0))))
    ;; `F0 80..8F` is overlong and `F4 90..BF` is past U+10FFFF.
    (if
      (i32.or
        (i32.and (i32.eq (local.get $c) (i32.const 0xf0)) (i32.lt_u (local.get $b1) (i32.const 0x90)))
        (i32.and (i32.eq (local.get $c) (i32.const 0xf4)) (i32.ge_u (local.get $b1) (i32.const 0x90))))
      (then (return (i32.const 0))))
    (i32.or
      (i32.or
        (i32.shl (i32.and (local.get $c) (i32.const 7)) (i32.const 18))
        (i32.shl (i32.and (local.get $b1) (i32.const 63)) (i32.const 12)))
      (i32.or
        (i32.shl (i32.and (local.get $b2) (i32.const 63)) (i32.const 6))
        (i32.and (local.get $b3) (i32.const 63)))))

  ;; True when bytes at `$p` are UTF-8 `ℤ` (`0xe2 0x84 0xa4`), used for signed
  ;; AnTT operators `<ℤ`, `≤ℤ`, `+ℤ`, `-ℤ`, `*ℤ`.
  (func $rattleHasIntZ (param $p i32) (result i32)
    (if (i32.gt_u (i32.add (local.get $p) (i32.const 3)) (global.get $end))
      (then (return (i32.const 0))))
    (i32.and
      (i32.eq (i32.load8_u (local.get $p)) (i32.const 0xe2))
      (i32.and
        (i32.eq (i32.load8_u (i32.add (local.get $p) (i32.const 1))) (i32.const 0x84))
        (i32.eq (i32.load8_u (i32.add (local.get $p) (i32.const 2))) (i32.const 0xa4)))))

  ;; True when `b'...'` at `$p` is a closed AnTT byte literal (`antt_text.rt:220-247`),
  ;; distinguishing `b'}'` and `b'\"'` from primed identifiers like `b'`.
  (func $rattleAnttByteLit (param $p i32) (result i32)
    (local $b2 i32)
    (local $b3 i32)
    (local.set $b2 (call $rustByte (i32.add (local.get $p) (i32.const 2))))
    (local.set $b3 (call $rustByte (i32.add (local.get $p) (i32.const 3))))
    (if
      (i32.and
        (i32.ge_u (local.get $b2) (i32.const 0x20))
        (i32.and
          (i32.le_u (local.get $b2) (i32.const 0x7e))
          (i32.and
            (i32.ne (local.get $b2) (i32.const 39))
            (i32.and (i32.ne (local.get $b2) (i32.const 92)) (i32.eq (local.get $b3) (i32.const 39))))))
      (then (return (i32.const 1))))
    (i32.and
      (i32.eq (local.get $b2) (i32.const 92))
      (i32.and
        (byteset.get "\\\"'nrt0" (local.get $b3))
        (i32.eq (call $rustByte (i32.add (local.get $p) (i32.const 4))) (i32.const 39)))))

  ;; True when `[$lhs,$rhs)` is one of the contextual words that start a contract
  ;; clause (`at_clause_word`, `parser/types.rt:661`): `always`, `canceled`,
  ;; `panics_only_if`, `spec`, `total_if`. Outside a clause list they are
  ;; ordinary identifiers, so callers must also check the position.
  (func $rattleClauseWord (param $lhs i32) (param $rhs i32) (result i32)
    (local $len i32)
    (local.set $len (i32.sub (local.get $rhs) (local.get $lhs)))
    (i32.or
      (i32.or
        (i32.and
          (i32.eq (local.get $len) (i32.const 4))
          (i32.eq (i32.load (local.get $lhs)) (i32.const "spec")))
        (i32.and
          (i32.eq (local.get $len) (i32.const 6))
          (i64.eq (i64.and (i64.load (local.get $lhs)) (i64.const 0xffffffffffff)) (i64.const "always"))))
      (i32.or
        (i32.and
          (i32.eq (local.get $len) (i32.const 8))
          (i32.or
            (i64.eq (i64.load (local.get $lhs)) (i64.const "canceled"))
            (i64.eq (i64.load (local.get $lhs)) (i64.const "total_if"))))
        (i32.and
          (i32.eq (local.get $len) (i32.const 14))
          (i32.and
            (i64.eq (i64.load (local.get $lhs)) (i64.const "panics_o"))
            (i64.eq
              (i64.and (i64.load offset=8 (local.get $lhs)) (i64.const 0xffffffffffff))
              (i64.const "nly_if")))))))

  ;; True when `$pc`, the first byte after a clause word and its spaces, can
  ;; continue a clause header: the `{` of its AnTT block, or the optional `*`
  ;; and name before it, as in `spec defaults { ... }` (`clause`,
  ;; `parser/signatures.rt:281`).
  (func $rattleClauseFollow (param $pc i32) (result i32)
    (i32.or
      (i32.or (i32.eq (local.get $pc) (i32.const "{")) (i32.eq (local.get $pc) (i32.const "*")))
      (call $lexIsIdentStart (local.get $pc))))

  ;; True when the closure head after a `move` that ends at `$p` is followed on
  ;; the same line by a contextual clause word, as in
  ;; `move |x| spec { ... } { ... }` or `move || total_if { ... } { ... }`.
  ;; A closure head is the only other place besides a function signature where
  ;; a clause list starts with a contextual word, and the lexer cannot tell a
  ;; closure's `|` from the operator without the `move` before it.
  (func $rattleMoveClause (param $p i32) (result i32)
    (local $c i32)
    (local $e i32)
    (local.set $p (call $lexSkipSpaceAt (local.get $p)))
    (if (i32.ne (call $rustByte (local.get $p)) (i32.const "|")) (then (return (i32.const 0))))
    (local.set $p (i32.add (local.get $p) (i32.const 1)))
    ;; skip the parameters up to the closing `|`; `||` closes at once
    (block $head
      (loop $l
        (local.set $c (call $rustByte (local.get $p)))
        (if (i32.or (i32.eqz (local.get $c)) (i32.eq (local.get $c) (i32.const 10)))
          (then (return (i32.const 0))))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br_if $l (i32.ne (local.get $c) (i32.const "|")))))
    (local.set $p (call $lexSkipSpaceAt (local.get $p)))
    (local.set $e (local.get $p))
    (block $word
      (loop $l
        (br_if $word (i32.eqz (call $lexIsIdentContinue (call $rustByte (local.get $e)))))
        (local.set $e (i32.add (local.get $e) (i32.const 1)))
        (br $l)))
    (i32.and
      (call $rattleClauseWord (local.get $p) (local.get $e))
      (call $rattleClauseFollow (call $rustByte (call $lexSkipSpaceAt (local.get $e))))))

  ;; Match Rattle contextual keywords outside declarations, member paths, and AnTT blocks.
  ;; `$clause` is non-zero where a contract clause may start: the lexer is past a
  ;; function's parameter list or a clause, and its body has not opened yet.
  ;; Returns `-1` when the word is an ordinary identifier; bit 10 (+1024) arms AnTT `{`.
  (func $rattleContextualWord (param $lhs i32) (param $rhs i32) (param $p i32) (param $pc i32) (param $clause i32) (result i32)
    (local $len i32)
    (local.set $len (i32.sub (local.get $rhs) (local.get $lhs)))
    ;; `asm fn` (`parser/items.rt:222`)
    (if
      (i32.and
        (i32.eq (local.get $len) (i32.const 3))
        (i32.eq (i32.and (i32.load (local.get $lhs)) (i32.const 0xffffff)) (i32.const "asm")))
      (then
        (if
          (i32.and
            (i32.le_u (i32.add (local.get $p) (i32.const 2)) (global.get $end))
            (i32.and
              (i32.eq (i32.load16_u (local.get $p)) (i32.const "fn"))
              (i32.eqz (call $lexIsIdentContinue (call $rustByte (i32.add (local.get $p) (i32.const 2)))))))
          (then (return (enum.get $Token.keyword))))
        (return (i32.const -1))))
    ;; `pin mut` / `pin const` / `pin field` (`parser/types.rt:340`); never `pin(...)`, `pin!(...)`, `let pin =`
    (if
      (i32.and
        (i32.eq (local.get $len) (i32.const 3))
        (i32.eq (i32.and (i32.load (local.get $lhs)) (i32.const 0xffffff)) (i32.const "pin")))
      (then
        (if
          (i32.or
            (i32.le_u (i32.sub (i32.or (local.get $pc) (i32.const 32)) (i32.const "a")) (i32.const 25))
            (i32.eq (local.get $pc) (i32.const "_")))
          (then (return (enum.get $Token.keyword))))
        (return (i32.const -1))))
    ;; `do { ... } finally { ... }` (`parser/blocks.rt:242`)
    (if
      (i32.and
        (i32.eq (local.get $len) (i32.const 7))
        (i64.eq (i64.and (i64.load (local.get $lhs)) (i64.const 0xffffffffffffff)) (i64.const "finally")))
      (then
        (return
          (select
            (enum.get $Token.keyword.control)
            (i32.const -1)
            (i32.eq (local.get $pc) (i32.const "{"))))))
    ;; Clause words: `spec { ... }`, `spec defaults { ... }`, `always io { ... }`,
    ;; `canceled { ... }`, `total_if { ... }`, `panics_only_if { ... }`. Without
    ;; the position test `if canceled { ... }` on a variable would open a contract.
    (if
      (i32.and
        (i32.ne (local.get $clause) (i32.const 0))
        (i32.and
          (call $rattleClauseWord (local.get $lhs) (local.get $rhs))
          (call $rattleClauseFollow (local.get $pc))))
      (then (return (i32.add (enum.get $Token.keyword) (i32.const 1024)))))
    (i32.const -1))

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
    ;; ¬ × ← → ↔ ↦ ∈ ∉ ∙ ∧ ∨ ∩ ∪ ∷ ≡ ≢ ≤ ≥ ⊆ ⊎ ◌ ⨾: AnTT contract operators
    (if
      (i32.or
        (i32.or (i32.eq (local.get $cp) (i32.const 0x00ac)) (i32.eq (local.get $cp) (i32.const 0x00d7)))
        (i32.or
          (i32.or (i32.eq (local.get $cp) (i32.const 0x2190)) (i32.eq (local.get $cp) (i32.const 0x2192)))
          (i32.or
            (i32.or (i32.eq (local.get $cp) (i32.const 0x2194)) (i32.eq (local.get $cp) (i32.const 0x21a6)))
            (i32.or
              (i32.or (i32.eq (local.get $cp) (i32.const 0x2208)) (i32.eq (local.get $cp) (i32.const 0x2209)))
              (i32.or
                (i32.or (i32.eq (local.get $cp) (i32.const 0x2219)) (i32.eq (local.get $cp) (i32.const 0x2237)))
                (i32.or
                  (i32.or (i32.eq (local.get $cp) (i32.const 0x2227)) (i32.eq (local.get $cp) (i32.const 0x2228)))
                  (i32.or
                    (i32.or (i32.eq (local.get $cp) (i32.const 0x2229)) (i32.eq (local.get $cp) (i32.const 0x222a)))
                    (i32.or
                      (i32.or (i32.eq (local.get $cp) (i32.const 0x2261)) (i32.eq (local.get $cp) (i32.const 0x2262)))
                      (i32.or
                        (i32.or (i32.eq (local.get $cp) (i32.const 0x2264)) (i32.eq (local.get $cp) (i32.const 0x2265)))
                        (i32.or
                          (i32.or (i32.eq (local.get $cp) (i32.const 0x2286)) (i32.eq (local.get $cp) (i32.const 0x228e)))
                          (i32.or (i32.eq (local.get $cp) (i32.const 0x25cc)) (i32.eq (local.get $cp) (i32.const 0x2a3e)))))))))))))
      (then (return (enum.get $Token.operator))))
    (enum.get $Token.none))

  ;; Scan a Rattle identifier, stopping before Unicode contract symbols (`≡`, `→`, `»`, ...).
  ;; Inside embedded AnTT blocks, also allow trailing `'` and `?` (`x'`, `get_elem?`).
  ;; `$inAntt` is the block nesting depth, so any non-zero value counts, not only odd ones.
  (func $rattleScanIdent (param $inAntt i32)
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
        (if
          (i32.and
            (i32.ne (local.get $inAntt) (i32.const 0))
            (i32.or (i32.eq (local.get $c) (i32.const 39)) (i32.eq (local.get $c) (i32.const "?"))))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (br $scan)))
        (br_if $done (i32.eqz (call $lexIsIdentContinue (local.get $c))))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (br $scan))))

  ;; Scan a Rattle numeric literal following `rattle/compiler/syntax/src/scan.rt:141-185`:
  ;; digits, optional trailing `.` (`1.`) or `.digits`, optional signed exponent `e±`
  ;; BEFORE any suffix (so `1usize+len` and `5isize-2` do not swallow `+`/`-`),
  ;; then ASCII word suffix only (stopping before non-ASCII symbols like `0≤n`).
  (func $rattleScanNumber
    (local $c i32)
    (local $next i32)
    (block $decDone
      (loop $dec
        (br_if $decDone (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (br_if $decDone (i32.eqz (i32.or (call $lexIsDigit (local.get $c)) (i32.eq (local.get $c) (i32.const "_")))))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (br $dec)))
    (if (i32.eq (call $rustByte (global.get $ptr)) (i32.const "."))
      (then
        (local.set $next (call $rustByte (i32.add (global.get $ptr) (i32.const 1))))
        (if (call $lexIsDigit (local.get $next))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (block $fracDone
              (loop $frac
                (br_if $fracDone (i32.ge_u (global.get $ptr) (global.get $end)))
                (local.set $c (i32.load8_u (global.get $ptr)))
                (br_if $fracDone
                  (i32.eqz (i32.or (call $lexIsDigit (local.get $c)) (i32.eq (local.get $c) (i32.const "_")))))
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (br $frac))))
          (else
            ;; `1.` is a float literal, while `1..2` is a range and `1.max(2)` is a method call.
            (if
              (i32.and
                (i32.ne (local.get $next) (i32.const "."))
                (i32.eqz (call $lexIsIdentContinue (local.get $next))))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (return)))))))
    ;; Signed exponent immediately after decimal digits/fraction (never after a suffix like `usize`).
    (local.set $c (call $rustByte (global.get $ptr)))
    (local.set $next (call $rustByte (i32.add (global.get $ptr) (i32.const 1))))
    (if
      (i32.and
        (i32.eq (i32.or (local.get $c) (i32.const 32)) (i32.const "e"))
        (i32.or (i32.eq (local.get $next) (i32.const "+")) (i32.eq (local.get $next) (i32.const "-"))))
      (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 2)))))
    ;; Trailing ASCII word characters: hex/bin/oct digits, unsigned exponents, and type suffixes.
    (block $tailDone
      (loop $tail
        (br_if $tailDone (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $c (i32.load8_u (global.get $ptr)))
        (br_if $tailDone
          (i32.or (i32.ge_u (local.get $c) (i32.const 0x80)) (i32.eqz (call $lexIsIdentContinue (local.get $c)))))
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (br $tail))))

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
    (local $anttArm i32)
    (local $anttDepth i32)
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

        ;; Embedded AnTT comments (`{- ... -}` and `-- ...`) inside contract/ghost blocks.
        (if (i32.and (global.get $rustRattle) (i32.ne (local.get $anttDepth) (i32.const 0)))
          (then
            (if (i32.and (i32.eq (local.get $c) (i32.const "{")) (i32.eq (local.get $c2) (i32.const "-")))
              (then
                (call $lexNestedBlockComment
                  (i32.const "{-")
                  (i32.const "-}")
                  (enum.get $Token.comment))
                (br $next)))
            (if (i32.and (i32.eq (local.get $c) (i32.const "-")) (i32.eq (local.get $c2) (i32.const "-")))
              (then
                (call $lexLineComment (i32.const 2) (enum.get $Token.comment))
                (br $next)))))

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
        ;; A `b`/`c` prefix before a quote starts a prefixed literal. Inside a
        ;; Rattle AnTT block `'` also ends primed identifiers, so there `b'` is
        ;; a literal only when `$rattleAnttByteLit` finds it closed and `c'`
        ;; never is. The nested `if` keeps that call off the Rust and Cairo
        ;; paths: Wasm evaluates both operands of `i32.and`/`i32.or`, so as an
        ;; operand it ran for every token of all three languages.
        (if
          (i32.and
            (i32.or (i32.eq (local.get $c) (i32.const "b")) (i32.eq (local.get $c) (i32.const "c")))
            (i32.or (i32.eq (local.get $c2) (i32.const 34)) (i32.eq (local.get $c2) (i32.const 39))))
          (then
            (if
              (i32.and
                (i32.eq (local.get $c2) (i32.const 39))
                (i32.and (global.get $rustRattle) (i32.ne (local.get $anttDepth) (i32.const 0))))
              (then
                (br_if $noStr (i32.ne (local.get $c) (i32.const "b")))
                (br_if $noStr (i32.eqz (call $rattleAnttByteLit (local.get $lhs))))))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok (enum.get $Token.string) (local.get $lhs) (global.get $ptr))
            (local.set $lhs (global.get $ptr))
            (local.set $p (local.get $c2))
            (br $str)))
        (if (i32.eq (local.get $c) (i32.const 34))
          (then
            (local.set $p (i32.const 34))
            (br $str)))
        (if
          (i32.and
            (i32.eq (local.get $c) (i32.const 39))
            (i32.eqz (i32.and (global.get $rustRattle) (i32.ne (local.get $anttDepth) (i32.const 0)))))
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
            (local.set $kind (call $rattleCodepoint (local.get $lhs)))
            (if (i32.eq (local.get $kind) (i32.const 0x00ab))
              (then
                ;; AnTT escaped identifier `«use»` / `«data»` stays a single variable token.
                (global.set $ptr
                  (call $utf8SpanEnd (i32.add (local.get $lhs) (i32.const 1)) (global.get $end)))
                (block $escDone
                  (loop $esc
                    (br_if $escDone (i32.ge_u (global.get $ptr) (global.get $end)))
                    (local.set $pc (i32.load8_u (global.get $ptr)))
                    (br_if $escDone
                      (i32.or (i32.eq (local.get $pc) (i32.const 10)) (i32.eq (local.get $pc) (i32.const 13))))
                    (local.set $kind (call $rattleCodepoint (global.get $ptr)))
                    (global.set $ptr
                      (call $utf8SpanEnd (i32.add (global.get $ptr) (i32.const 1)) (global.get $end)))
                    (br_if $escDone (i32.eq (local.get $kind) (i32.const 0x00bb)))
                    (br $esc)))
                (local.set $hl (enum.get $Token.variable))
                (br $tok)))
            (local.set $hl (call $rattleUnicodeKind (local.get $kind)))
            (if (i32.ne (local.get $hl) (enum.get $Token.none))
              (then
                (global.set $ptr
                  (call $utf8SpanEnd (i32.add (local.get $lhs) (i32.const 1)) (global.get $end)))
                ;; Signed AnTT comparison `≤ℤ`
                (if
                  (i32.and
                    (i32.eq (local.get $kind) (i32.const 0x2264))
                    (call $rattleHasIntZ (global.get $ptr)))
                  (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 3)))))
                (br $tok)))))

        (if (call $lexIsIdentStart (local.get $c))
          (then
            ;; a pending fn head outside its type parameters expects only the
            ;; opening paren; any other identifier here is stale context
            (if (i32.and (global.get $sigFnPend) (i32.eqz (global.get $sigFnAngle)))
              (then (global.set $sigFnPend (i32.const 0))))
            (if (global.get $rustRattle)
              (then (call $rattleScanIdent (local.get $anttDepth)))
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
                              (keyword-table.value $rattleWords (local.get $lhs) (local.get $rhs)))
                            (if
                              (i32.and
                                (i32.eq (local.get $kind) (i32.const -1))
                                (i32.and
                                  (i32.eqz (local.get $anttDepth))
                                  (i32.and (i32.eqz (local.get $expect)) (i32.eqz (local.get $member)))))
                              (then
                                (local.set $p (call $lexSkipSpaceAt (local.get $rhs)))
                                (local.set $kind
                                  (call $rattleContextualWord
                                    (local.get $lhs)
                                    (local.get $rhs)
                                    (local.get $p)
                                    (call $rustByte (local.get $p))
                                    (i32.and (local.get $anttArm) (i32.const 2))))))))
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
                    (if (i32.and (global.get $rustRattle) (i32.eqz (local.get $anttDepth)))
                      (then
                        ;; bits 10 and 11 of $kind become bits 0 and 1 of $anttArm:
                        ;; arm the next `{`, and enter clause position
                        (local.set $anttArm
                          (i32.or
                            (local.get $anttArm)
                            (i32.and (i32.shr_u (local.get $kind) (i32.const 10)) (i32.const 3))))
                        ;; `for "target" { ... }` is a clause (`parser/types.rt:678`);
                        ;; elsewhere `for` starts a loop
                        (if
                          (i32.and
                            (i32.and
                              (i32.ne (i32.and (local.get $anttArm) (i32.const 2)) (i32.const 0))
                              (i32.eq (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 3)))
                            (i32.eq
                              (i32.and (i32.load (local.get $lhs)) (i32.const 0xffffff))
                              (i32.const "for")))
                          (then
                            (if
                              (i32.eq
                                (call $rustByte (call $lexSkipSpaceAt (local.get $rhs)))
                                (i32.const 34))
                              (then (local.set $anttArm (i32.const 3))))))
                        ;; a `move` closure whose head is followed by a clause word
                        (if
                          (i32.and
                            (i32.eq (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 4))
                            (i32.eq (i32.load (local.get $lhs)) (i32.const "move")))
                          (then
                            (if (call $rattleMoveClause (local.get $rhs))
                              (then
                                (local.set $anttArm
                                  (i32.or (local.get $anttArm) (i32.const 2)))))))))
                    (if (i32.and (i32.shr_u (local.get $kind) (i32.const 8)) (i32.const 3))
                      (then (local.set $expect (i32.and (i32.shr_u (local.get $kind) (i32.const 8)) (i32.const 3))))))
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
                          (then
                            (local.set $hl (enum.get $Token.function))
                            ;; `prove! { ... }` opens an embedded AnTT block in Rattle
                            (if
                              (i32.and
                                (global.get $rustRattle)
                                (i32.and
                                  (i32.eqz (local.get $anttDepth))
                                  (i32.and
                                    (i32.eq (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 5))
                                    (i64.eq
                                      (i64.and (i64.load (local.get $lhs)) (i64.const 0xffffffffff))
                                      (i64.const "prove")))))
                              (then
                                (local.set $anttArm (i32.or (local.get $anttArm) (i32.const 1))))))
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
            ;; only a `mut` (or Rattle `pin`) binding modifier keeps the next name in position
            (global.set $sigPattern
              (i32.and
                (global.get $sigPattern)
                (i32.and
                  (i32.eq (i32.sub (local.get $rhs) (local.get $lhs)) (i32.const 3))
                  (i32.or
                    (i32.eq
                      (i32.and (i32.load (local.get $lhs)) (i32.const 0xffffff))
                      (i32.const "mut"))
                    (i32.and
                      (global.get $rustRattle)
                      (i32.eq
                        (i32.and (i32.load (local.get $lhs)) (i32.const 0xffffff))
                        (i32.const "pin")))))))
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
                      (then
                        (call $sigUnmark)
                        ;; Rattle: contract clauses may follow a function's
                        ;; parameter list, up to its body or `;`
                        (if (i32.and (global.get $rustRattle) (i32.eqz (local.get $anttDepth)))
                          (then
                            (local.set $anttArm (i32.or (local.get $anttArm) (i32.const 2)))))))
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
            (if (global.get $rustRattle)
              (then
                (if (i32.eq (local.get $c) (i32.const "{"))
                  (then
                    ;; An armed `{`, or any `{` inside AnTT, nests one level and
                    ;; keeps the clause position: another clause may follow
                    ;; this one. An unarmed `{` outside AnTT opens a body, where
                    ;; clause words are ordinary identifiers again.
                    (if
                      (i32.or
                        (i32.ne (local.get $anttDepth) (i32.const 0))
                        (i32.and (local.get $anttArm) (i32.const 1)))
                      (then
                        (local.set $anttDepth (i32.add (local.get $anttDepth) (i32.const 1)))
                        (local.set $anttArm (i32.and (local.get $anttArm) (i32.const 2))))
                      (else (local.set $anttArm (i32.const 0))))))
                ;; `$anttDepth` is a count, so test it against zero: a bitwise AND with
                ;; the 0/1 comparison would drop even depths such as `ensures { Unit {0} }`.
                (if
                  (i32.and
                    (i32.eq (local.get $c) (i32.const "}"))
                    (i32.ne (local.get $anttDepth) (i32.const 0)))
                  (then (local.set $anttDepth (i32.sub (local.get $anttDepth) (i32.const 1)))))))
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
            ;; Rattle: outside AnTT a `;` disarms a pending clause header. It
            ;; also ends the clause position when it ends a bodiless
            ;; declaration, but not inside an array type such as
            ;; `-> [u8; 4] spec { ... }`, where more of the line follows.
            (if
              (i32.and
                (i32.and (global.get $rustRattle) (i32.eq (local.get $c) (i32.const ";")))
                (i32.eqz (local.get $anttDepth)))
              (then
                (local.set $p (call $rustByte (call $lexSkipSpaceAt (global.get $ptr))))
                (local.set $anttArm
                  (select
                    (i32.const 0)
                    (i32.and (local.get $anttArm) (i32.const 2))
                    (i32.or
                      (i32.or (i32.eqz (local.get $p)) (i32.eq (local.get $p) (i32.const "}")))
                      (i32.or
                        (i32.eq (local.get $p) (i32.const "/"))
                        (i32.or (i32.eq (local.get $p) (i32.const 10)) (i32.eq (local.get $p) (i32.const 13)))))))))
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
            (local.set $member
              (i32.and
                (i32.ne (local.get $c2) (i32.const "."))
                (i32.or
                  (i32.eqz (i32.and (global.get $rustRattle) (i32.ne (local.get $anttDepth) (i32.const 0))))
                  (call $lexIsIdentStart (local.get $c2)))))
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
                  (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1))))))
              (else
                ;; Signed AnTT integer operators: `<ℤ`, `+ℤ`, `-ℤ`, `*ℤ`
                (if
                  (i32.and
                    (global.get $rustRattle)
                    (i32.and
                      (byteset.get "<+-*" (local.get $c))
                      (call $rattleHasIntZ (global.get $ptr))))
                  (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 3)))))))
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
