(module
  (import "../embed.wat")
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (memory-region $mem.markdownFenceStack 96)

  (import "@pierre/wat-tools/common.wat")
  (import "../languages.wat")

  ;; A fence can name `markdown` (or `mdx`, which re-enters markdown), so the
  ;; nesting depth is chosen by the input. The counter is raised and lowered
  ;; around each delegation and so returns to zero on its own; never reset it
  ;; in `$hlMarkdown`, which is itself one of the recursive entry points.
  (global $markdownDepth (mut i32) (i32.const 0))
  ;; Save an open fence's byte, length, block-quote depth, and body language
  ;; for the next chunk. Globals hold the document's outer fence.
  ;; Nested Markdown/MDX fences use per-depth $mem.markdownFenceStack records
  ;; so inner and outer fences survive together. The live tokenizer captures
  ;; both. $streamResetGlobals clears both. MDX also uses fence byte 1 for
  ;; an open ESM block (see $mdxEsmRange).
  (global $markdownStreamFence (mut i32) (i32.const 0))
  (global $markdownStreamFenceLen (mut i32) (i32.const 0))
  (global $markdownStreamLang (mut i32) (i32.const 0))

  ;; Address of the 12-byte fence register record for nesting depth $depth
  ;; (1..8); depth 0 lives in the globals above.
  (func $markdownFenceSlot (param $depth i32) (result i32)
    (i32.add
      (i32.const $mem.markdownFenceStack)
      (i32.mul (i32.sub (local.get $depth) (i32.const 1)) (i32.const 12))))

  ;; Fence byte of the fence left open at the current depth, 0 when none.
  (func $markdownFenceReg (result i32)
    (if (i32.eqz (global.get $markdownDepth))
      (then (return (global.get $markdownStreamFence))))
    (i32.load (call $markdownFenceSlot (global.get $markdownDepth))))

  ;; Record the fence left open at the current depth; a zero $fence clears it.
  (func $markdownFenceSet (param $fence i32) (param $len i32) (param $lang i32)
    (local $slot i32)
    (if (i32.eqz (global.get $markdownDepth))
      (then
        (global.set $markdownStreamFence (local.get $fence))
        (global.set $markdownStreamFenceLen (local.get $len))
        (global.set $markdownStreamLang (local.get $lang))
        (return)))
    (local.set $slot (call $markdownFenceSlot (global.get $markdownDepth)))
    (i32.store (local.get $slot) (local.get $fence))
    (i32.store offset=4 (local.get $slot) (local.get $len))
    (i32.store offset=8 (local.get $slot) (local.get $lang)))

  ;; Forget the fences recorded by bodies nested below the current depth.
  ;; Once the fence at this depth closes, whatever its body left open is
  ;; text of a finished block and must not resume in a later chunk.
  (func $markdownFenceClearDeeper
    (local $from i32)
    (local.set $from (call $markdownFenceSlot (i32.add (global.get $markdownDepth) (i32.const 1))))
    (if (i32.lt_u (local.get $from) (i32.const $mem.markdownFenceStack+96))
      (then
        (memory.fill
          (local.get $from)
          (i32.const 0)
          (i32.sub (i32.const $mem.markdownFenceStack+96) (local.get $from))))))

  ;; Transient: did the last $markdownCodeRange call run a body lexer? The
  ;; caller folds it into the fence registers (bit 15 of the language slot) so
  ;; a later chunk knows whether the body's lexer already checkpointed state
  ;; for this fence.
  (global $markdownBodyRan (mut i32) (i32.const 0))
  (global $markdownFenceEnded (mut i32) (i32.const 0))

  ;; Highlight fence body [$from,$to) as $lang. Start a fresh lexer for
  ;; whole-buffer input or the first streamed chunk.
  ;; For $resume, run shared modes and language resume hooks first, bounded
  ;; by the fence closer. Checkpoint lexers use stream depth 0 to save locals.
  ;; Nested Markdown/MDX bodies stay bounded one level deeper and store
  ;; their state in per-depth fence registers.
  (func $markdownCodeRange (param $lang i32) (param $from i32) (param $to i32) (param $resume i32)
    (local $save i32)
    (local $saveDoc i32)
    (local $saveDepth i32)
    (local $saveReset i32)
    (global.set $markdownBodyRan (i32.const 0))
    (if (i32.ge_u (local.get $from) (local.get $to))
      (then
        (global.set $ptr (local.get $to))
        (return)))
    ;; Past the limit the body stays literal text rather than growing the stack:
    ;; the contract says a lexer is total, and a trap would break that.
    ;; In a modular build each nested body has its own module
    ;; instance, so $markdownDepth stays 0. The host writes the depth of the
    ;; instance to control byte 14.
    (if
      (i32.ge_u
        (select
          (i32.load8_u (i32.const 14))
          (global.get $markdownDepth)
          (global.get $externalEmbedding))
        (i32.const 8))
      (then
        (call $emitTok (enum.get $Token.text.literal) (local.get $from) (local.get $to))
        (global.set $ptr (local.get $to))
        (return)))
    (global.set $markdownBodyRan (i32.const 1))
    (if (global.get $externalEmbedding)
      (then
        (drop
          (call $embedLanguage
            (local.get $lang) (local.get $from) (local.get $to)
            (select (i32.eqz (local.get $resume)) (i32.const -1) (global.get $streaming))
            (i32.const -2)))
        (global.set $ptr (local.get $to))
        (return)))
    ;; IDs from 256 are lexers that the host registered
    (if (i32.gt_u (local.get $lang) (i32.const 255))
      (then
        (call $embedFence (local.get $lang) (local.get $from) (local.get $to) (local.get $resume))
        (global.set $ptr (local.get $to))
        (return)))
    (global.set $markdownDepth (i32.add (global.get $markdownDepth) (i32.const 1)))
    (local.set $save (global.get $end))
    (global.set $end (local.get $to))
    (global.set $ptr (local.get $from))
    ;; the body is a document of its own, starting here unless it resumes
    (local.set $saveDoc (global.get $docStart))
    (global.set $docStart
      (select
        (local.get $from)
        (i32.const 0)
        (i32.eqz (i32.and (global.get $streaming) (local.get $resume)))))
    (block $codeDone
      (if
        (i32.or
          (i32.eq (local.get $lang) (enum.get $Language.markdown))
          (i32.eq (local.get $lang) (enum.get $Language.mdx)))
        (then
          ;; A `markdown` or `mdx` body first resumes the fence its previous
          ;; chunk left open at this depth, as the document does at top level;
          ;; the lexer then continues after the closer, or the range is spent.
          (if (global.get $streaming)
            (then
              (if (call $markdownFenceReg)
                (then (br_if $codeDone (call $markdownStreamResume)))
                (else
                  (if (local.get $resume)
                    (then
                      (if (global.get $streamRegionKind)
                        (then (br_if $codeDone (call $streamResumeLang (local.get $lang)))))
                      (br_if $codeDone (call $streamResumeCommon))))))
              (br_if $codeDone (i32.ge_u (global.get $ptr) (global.get $end)))))
          (if (i32.eq (local.get $lang) (enum.get $Language.markdown))
            (then (call $hlMarkdown))
            (else (call $hlMdx)))
          (br $codeDone)))
      ;; a fresh body is a fresh sub-document for the shared parameter-machine
      ;; globals; a resumed one keeps them
      (if (i32.or (i32.eqz (global.get $streaming)) (i32.eqz (local.get $resume)))
        (then (call $sigReset)))
      (local.set $saveDepth (global.get $streamDepth))
      (local.set $saveReset (global.get $streamReset))
      (if (global.get $streaming)
        (then
          (global.set $streamDepth (i32.const 0))
          (global.set $streamReset (i32.eqz (local.get $resume)))))
      (block $bodyDone
        ;; the ECMAScript family keeps its own resumable machine
        (if
          (i32.and
            (i32.and (global.get $streaming) (local.get $resume))
            (i32.eqz (call $isEcmaLang (local.get $lang))))
          (then
            (if (global.get $streamRegionKind)
              (then (br_if $bodyDone (call $streamResumeLang (local.get $lang)))))
            (br_if $bodyDone (call $streamResumeCommon))
            (br_if $bodyDone (call $streamResumeLang (local.get $lang)))))
        (call $markdownFenceLexer (local.get $lang) (local.get $resume)))
      (if (global.get $streaming)
        (then
          (global.set $streamDepth (local.get $saveDepth))
          (global.set $streamReset (local.get $saveReset)))))
    (global.set $markdownDepth (i32.sub (global.get $markdownDepth) (i32.const 1)))
    (global.set $docStart (local.get $saveDoc))
    (global.set $end (local.get $save))
    (global.set $ptr (local.get $to)))

  ;; Emit the block-quote prefix of the line at $p - up to $quotes levels of
  ;; at most three spaces, `>`, and one optional blank, as the fence closer
  ;; scan accepts them - and return where the line's content starts. A lazy
  ;; line that lacks some of the markers keeps the rest as content.
  (func $markdownQuotePrefix (param $p i32) (param $lineEnd i32) (param $quotes i32) (result i32)
    (local $q i32)
    (block $done
      (loop $level
        (br_if $done (i32.eqz (local.get $quotes)))
        (local.set $q (call $markdownSkipIndent (local.get $p) (local.get $lineEnd)))
        (br_if $done (i32.ge_u (local.get $q) (local.get $lineEnd)))
        (br_if $done (i32.ne (i32.load8_u (local.get $q)) (i32.const ">")))
        (call $emitGap (local.get $p) (local.get $q))
        (local.set $p (i32.add (local.get $q) (i32.const 1)))
        (call $emitTok (enum.get $Token.punctuation.markup) (local.get $q) (local.get $p))
        (if
          (i32.and
            (i32.lt_u (local.get $p) (local.get $lineEnd))
            (i32.eq (i32.load8_u (local.get $p)) (i32.const 32)))
          (then
            (local.set $p (i32.add (local.get $p) (i32.const 1)))
            (call $emitGap (i32.sub (local.get $p) (i32.const 1)) (local.get $p))))
        (local.set $quotes (i32.sub (local.get $quotes) (i32.const 1)))
        (br $level)))
    (local.get $p))

  ;; Highlight the fence body [$from,$to): line by line behind block-quote
  ;; markers, else with its language's lexer, else as literal text.
  (func $markdownFenceBody
    (param $lang i32) (param $from i32) (param $to i32) (param $quotes i32) (param $resume i32)
    (if (call $markdownQuotedLines (local.get $quotes) (local.get $lang))
      (then
        (call $markdownQuotedBody
          (local.get $lang)
          (local.get $from)
          (local.get $to)
          (local.get $quotes)
          (local.get $resume))
        (return)))
    (if (local.get $lang)
      (then
        (call $markdownCodeRange (local.get $lang) (local.get $from) (local.get $to) (local.get $resume))
        (return)))
    (call $emitTok (enum.get $Token.text.literal) (local.get $from) (local.get $to)))

  ;; Emit the closing fence line at $ptr - its block-quote prefix as markup,
  ;; then the fence through the line break - and move $ptr past it.
  (func $markdownFenceCloser (param $quotes i32)
    (local $after i32)
    (local $lineEnd i32)
    (local.set $lineEnd (call $markdownLineEnd (global.get $ptr)))
    (local.set $after (call $markdownAfterLine (local.get $lineEnd)))
    (call $emitTok
      (enum.get $Token.punctuation.delimiter)
      (call $markdownQuotePrefix (global.get $ptr) (local.get $lineEnd) (local.get $quotes))
      (local.get $after))
    (global.set $ptr (local.get $after)))

  ;; Is the body of a fence opened behind $quotes block-quote markers lexed
  ;; line by line ($markdownQuotedBody)? Not for nested markdown and MDX,
  ;; which read the `>` prefixes as their own block quotes.
  (func $markdownQuotedLines (param $quotes i32) (param $lang i32) (result i32)
    (i32.and
      (i32.ne (local.get $quotes) (i32.const 0))
      (i32.and
        (i32.ne (local.get $lang) (enum.get $Language.markdown))
        (i32.ne (local.get $lang) (enum.get $Language.mdx)))))

  ;; Highlight the body [$from,$to) of a fence opened behind $quotes
  ;; block-quote markers. Each line's `>` prefix is markup, not code, so the
  ;; body lexer runs on each line's content through its stream entry, even
  ;; for whole input. Keep its state across lines and actual stream chunks.
  (func $markdownQuotedBody
    (param $lang i32) (param $from i32) (param $to i32) (param $quotes i32) (param $resume i32)
    (local $after i32)
    (local $lineEnd i32)
    (local $p i32)
    (local $saveEof i32)
    (local $saveStreaming i32)
    (local.set $saveEof (global.get $eof))
    (local.set $saveStreaming (global.get $streaming))
    (global.set $streaming (i32.const 1))
    (block $done
      (loop $lines
        (br_if $done (i32.ge_u (local.get $from) (local.get $to)))
        (local.set $lineEnd (call $markdownLineEnd (local.get $from)))
        (if (i32.gt_u (local.get $lineEnd) (local.get $to))
          (then (local.set $lineEnd (local.get $to))))
        (local.set $p
          (call $markdownQuotePrefix (local.get $from) (local.get $lineEnd) (local.get $quotes)))
        (local.set $after (call $markdownAfterLine (local.get $lineEnd)))
        (if (i32.gt_u (local.get $after) (local.get $to))
          (then (local.set $after (local.get $to))))
        (if (local.get $lang)
          (then
            (global.set $eof (local.get $after))
            (call $markdownCodeRange (local.get $lang) (local.get $p) (local.get $after) (local.get $resume))
            (local.set $resume (i32.or (local.get $resume) (global.get $markdownBodyRan))))
          (else (call $emitTok (enum.get $Token.text.literal) (local.get $p) (local.get $after))))
        (local.set $from (local.get $after))
        (br $lines)))
    (global.set $eof (local.get $saveEof))
    (global.set $streaming (local.get $saveStreaming))
    (if (i32.eqz (local.get $saveStreaming))
      (then (call $markdownClearEmbeddedStream)))
    (global.set $markdownBodyRan (local.get $resume))
    (global.set $ptr (local.get $to)))

  ;; Dispatch a fence body to its language's lexer; $ptr, $end, and the
  ;; stream globals are already set up by $markdownCodeRange. While
  ;; streaming, the ECMAScript family runs its resumable entry so an open
  ;; template or comment carries to the next chunk of the fence.
  (func $markdownFenceLexer (param $lang i32) (param $resume i32)
    (if (global.get $streaming)
      (then
        (if (call $ecmaStreamLang (local.get $lang) (i32.eqz (local.get $resume)))
          (then (return)))))
    (call $highlightLang (local.get $lang)))

  ;; First CR or LF at or after $p, or $end - one SIMD compare per 16 bytes.
  ;; Every caller passes $p <= $end, so the shared finder's clamp to $end
  ;; matches the old scalar walk exactly.
  (func $markdownLineEnd (param $p i32) (result i32)
    (call $lexFindEither (local.get $p) (i32.const 10) (i32.const 13)))

  ;; ASCII letter or digit, or any byte of a non-ASCII code point: the
  ;; "alphanumeric" of CommonMark's flanking rules, approximated per byte.
  (func $markdownIsAlnum (param $c i32) (result i32)
    (i32.or
      (i32.ge_u (local.get $c) (i32.const 0x80))
      (byteset.get "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz" (local.get $c))))

  ;; ASCII punctuation, the only bytes a backslash may escape.
  (func $markdownIsPunct (param $c i32) (result i32)
    (i32.or
      (i32.or
        (i32.le_u (i32.sub (local.get $c) (i32.const "!")) (i32.const 14))
        (i32.le_u (i32.sub (local.get $c) (i32.const ":")) (i32.const 6)))
      (i32.or
        (i32.le_u (i32.sub (local.get $c) (i32.const "[")) (i32.const 5))
        (i32.le_u (i32.sub (local.get $c) (i32.const "{")) (i32.const 3)))))

  ;; End of the code span whose opening backtick run starts at $lhs: just
  ;; past the first later run of exactly the same length before $lineEnd, or
  ;; 0 when the line has none. $hlMarkdown's inline-code branch pairs spans
  ;; with it, and the emphasis closer scan uses it so it never pairs a marker
  ;; inside a code span.
  (func $markdownCodeSpanEnd (param $lhs i32) (param $lineEnd i32) (result i32)
    (local $count i32)
    (local $p i32)
    (local $q i32)
    (local.set $p (call $markdownRunEnd (local.get $lhs) (local.get $lineEnd)))
    (local.set $count (i32.sub (local.get $p) (local.get $lhs)))
    (block $none
      (loop $code
        ;; hop backtick to backtick with SIMD, bounded to the line
        (local.set $p
          (call $scanFindSpecial
            (local.get $p)
            (local.get $lineEnd)
            (i32.const "`")
            (i32.const 0)
            (i32.const 0)))
        (br_if $none (i32.ge_u (local.get $p) (local.get $lineEnd)))
        (local.set $q (call $markdownRunEnd (local.get $p) (local.get $lineEnd)))
        (if (i32.eq (i32.sub (local.get $q) (local.get $p)) (local.get $count))
          (then (return (local.get $q))))
        (local.set $p (local.get $q))
        (br $code)))
    (i32.const 0))

  ;; End of the delimiter run starting at $p, bounded by $stop.
  (func $markdownRunEnd (param $p i32) (param $stop i32) (result i32)
    (local $marker i32)
    (local.set $marker (i32.load8_u (local.get $p)))
    (loop $run
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br_if $run (i32.and (i32.lt_u (local.get $p) (local.get $stop))
        (i32.eq (i32.load8_u (local.get $p)) (local.get $marker)))))
    (local.get $p))

  (func $markdownAfterLine (param $p i32) (result i32)
    (if (i32.lt_u (local.get $p) (global.get $end))
      (then
        (if
          (i32.and
            (i32.eq (i32.load8_u (local.get $p)) (i32.const 13))
            (i32.and
              (i32.lt_u (i32.add (local.get $p) (i32.const 1)) (global.get $end))
              (i32.eq (i32.load8_u offset=1 (local.get $p)) (i32.const 10))))
          (then (return (i32.add (local.get $p) (i32.const 2)))))
        (return (i32.add (local.get $p) (i32.const 1)))))
    (local.get $p))

  ;; End of a list marker at $p (below $end) - `-`, `+`, `*`, or digits then
  ;; `.` or `)` - or $p when none starts there. The blank that must follow
  ;; is the caller's check. Shared with the MDX fence pre-scan so both read
  ;; list items alike.
  (func $markdownListMarkerEnd (param $p i32) (result i32)
    (local $c i32)
    (local $q i32)
    (local.set $c (i32.load8_u (local.get $p)))
    (if
      (i32.or
        (i32.eq (local.get $c) (i32.const "-"))
        (i32.or (i32.eq (local.get $c) (i32.const "+")) (i32.eq (local.get $c) (i32.const "*"))))
      (then (return (i32.add (local.get $p) (i32.const 1)))))
    (local.set $q (local.get $p))
    (block $digitsDone
      (loop $digits
        (br_if $digitsDone (i32.ge_u (local.get $q) (global.get $end)))
        (br_if $digitsDone (i32.eqz (call $lexIsDigit (i32.load8_u (local.get $q)))))
        (local.set $q (i32.add (local.get $q) (i32.const 1)))
        (br $digits)))
    (if
      (i32.and
        (i32.gt_u (local.get $q) (local.get $p))
        (i32.and
          (i32.lt_u (local.get $q) (global.get $end))
          (i32.or
            (i32.eq (i32.load8_u (local.get $q)) (i32.const "."))
            (i32.eq (i32.load8_u (local.get $q)) (i32.const ")")))))
      (then (return (i32.add (local.get $q) (i32.const 1)))))
    (local.get $p))

  ;; Skip up to three spaces from $p, bounded by $stop: the indentation a
  ;; block construct may carry without becoming indented code.
  (func $markdownSkipIndent (param $p i32) (param $stop i32) (result i32)
    (local $n i32)
    (block $done
      (loop $l
        (br_if $done (i32.ge_u (local.get $n) (i32.const 3)))
        (br_if $done (i32.ge_u (local.get $p) (local.get $stop)))
        (br_if $done (i32.ne (i32.load8_u (local.get $p)) (i32.const 32)))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (br $l)))
    (local.get $p))

  ;; Encode a fence's indentation for $markdownFenceClose and the stream
  ;; register's upper half. Same-line list markers ($hasList != 0) record a
  ;; strict container indent so a less-indented line ends the block; standalone
  ;; fences indented 4+ columns set bit 15 to allow closers up to indent+3
  ;; without ending the block on less-indented body lines. 0..3 spaces keep 0
  ;; so four-space indented code never closes a top-level fence.
  (func $markdownEncodeFenceIndent (param $cols i32) (param $hasList i32) (result i32)
    (if (i32.gt_u (local.get $cols) (i32.const 0x7fff))
      (then (local.set $cols (i32.const 0x7fff))))
    (if (local.get $hasList)
      (then (return (local.get $cols))))
    (if (i32.ge_u (local.get $cols) (i32.const 4))
      (then (return (i32.or (local.get $cols) (i32.const 0x8000)))))
    (i32.const 0))

  ;; Find the first fence closer line at or after $p. Require $quotes quote
  ;; markers, at most three spaces, at least $len $fence bytes, then blanks.
  ;; Match the opener's container prefixes. Return $end if no closer exists.
  ;; A missing container prefix ends the body before that line and sets
  ;; $markdownFenceEnded. MDX shares this scan to use the same body bounds.
  (func $markdownFenceClose
    (param $p i32)
    (param $fence i32)
    (param $len i32)
    (param $quotes i32)
    (param $indent i32)
    (result i32)
    (local $c i32)
    (local $lineEnd i32)
    (local $maxIndent i32)
    (local $n i32)
    (local $q i32)
    (global.set $markdownFenceEnded (i32.const 0))
    (local.set $maxIndent (i32.add (i32.and (local.get $indent) (i32.const 0x7fff)) (i32.const 3)))
    (block $done
      (loop $lines
        (br_if $done (i32.ge_u (local.get $p) (global.get $end)))
        (local.set $lineEnd (call $markdownLineEnd (local.get $p)))
        (local.set $q (local.get $p))
        (block $skip
          ;; each block-quote level: up to three spaces, `>`, one optional blank
          (local.set $n (local.get $quotes))
          (block $quotesDone
            (loop $quoteLevel
              (br_if $quotesDone (i32.eqz (local.get $n)))
              (local.set $q (call $markdownSkipIndent (local.get $q) (local.get $lineEnd)))
              (if (i32.or
                    (i32.ge_u (local.get $q) (local.get $lineEnd))
                    (i32.ne (i32.load8_u (local.get $q)) (i32.const ">")))
                (then
                  (global.set $markdownFenceEnded (i32.const 1))
                  (return (local.get $p))))
              (local.set $q (i32.add (local.get $q) (i32.const 1)))
              (if
                (i32.and
                  (i32.lt_u (local.get $q) (local.get $lineEnd))
                  (i32.eq (i32.load8_u (local.get $q)) (i32.const 32)))
                (then (local.set $q (i32.add (local.get $q) (i32.const 1)))))
              (local.set $n (i32.sub (local.get $n) (i32.const 1)))
              (br $quoteLevel)))
          (if (i32.and (local.get $indent) (i32.const 0x8000))
            (then
              ;; Standalone indented fence: accept closers up to opener indent + 3
              ;; columns without ending the block on less-indented body lines.
              (local.set $n (i32.const 0))
              (block $looseDone
                (loop $loose
                  (br_if $looseDone (i32.ge_u (local.get $q) (local.get $lineEnd)))
                  (local.set $c (i32.load8_u (local.get $q)))
                  (br_if $looseDone (i32.eqz (byteset.get " \09" (local.get $c))))
                  (local.set $n
                    (i32.add (local.get $n)
                      (select (i32.sub (i32.const 4) (i32.and (local.get $n) (i32.const 3)))
                        (i32.const 1) (i32.eq (local.get $c) (i32.const 9)))))
                  (br_if $skip (i32.gt_u (local.get $n) (local.get $maxIndent)))
                  (local.set $q (i32.add (local.get $q) (i32.const 1)))
                  (br $loose))))
            (else
              (local.set $n (i32.const 0))
              (block $indentDone
                (loop $indent
                  (br_if $indentDone (i32.ge_u (local.get $n) (local.get $indent)))
                  (br_if $skip (i32.ge_u (local.get $q) (local.get $lineEnd)))
                  (local.set $c (i32.load8_u (local.get $q)))
                  (if (i32.eqz (byteset.get " \09" (local.get $c)))
                    (then
                      (global.set $markdownFenceEnded (i32.const 1))
                      (return (local.get $p))))
                  (local.set $n
                    (i32.add (local.get $n)
                      (select (i32.sub (i32.const 4) (i32.and (local.get $n) (i32.const 3)))
                        (i32.const 1) (i32.eq (local.get $c) (i32.const 9)))))
                  (local.set $q (i32.add (local.get $q) (i32.const 1)))
                  (br $indent)))
              (local.set $q (call $markdownSkipIndent (local.get $q) (local.get $lineEnd)))))
          (local.set $n (local.get $q))
          (block $runDone
            (loop $run
              (br_if $runDone (i32.ge_u (local.get $q) (local.get $lineEnd)))
              (br_if $runDone (i32.ne (i32.load8_u (local.get $q)) (local.get $fence)))
              (local.set $q (i32.add (local.get $q) (i32.const 1)))
              (br $run)))
          (br_if $skip (i32.lt_u (i32.sub (local.get $q) (local.get $n)) (local.get $len)))
          (block $spaceDone
            (loop $space
              (br_if $spaceDone (i32.ge_u (local.get $q) (local.get $lineEnd)))
              (local.set $c (i32.load8_u (local.get $q)))
              (br_if $spaceDone
                (i32.and
                  (i32.ne (local.get $c) (i32.const 32))
                  (i32.ne (local.get $c) (i32.const 9))))
              (local.set $q (i32.add (local.get $q) (i32.const 1)))
              (br $space)))
          (if (i32.eq (local.get $q) (local.get $lineEnd))
            (then (return (local.get $p)))))
        (local.set $p (call $markdownAfterLine (local.get $lineEnd)))
        (br $lines)))
    (global.get $end))

  ;; Clear embedded lexer state when its range ends within this chunk.
  ;; Fence bodies and inline HTML temporarily replace $end. An embedded
  ;; lexer can save an unfinished mode there as if the chunk had ended.
  ;; Keep that state only if the range continues in the next chunk.
  ;; Otherwise it must not affect the Markdown that follows.
  ;; A finished body's leftovers would also keep live line states after it
  ;; from matching, so clear every body lexer's state too.
  (func $markdownClearEmbeddedStream
    (global.set $streamRegionKind (i32.const 0))
    (global.set $streamRegionStarted (i32.const 0))
    (if (global.get $externalEmbedding)
      (then (return)))
    (global.set $fenceState (i32.const 0))
    (call $streamClearEmbedded)
    (global.set $phpStreamingCode (i32.const 0))
    (global.set $phpStreamDecl (i32.const 0))
    (global.set $phpStreamMember (i32.const 0))
    (global.set $bashArith (i32.const 0))
    (global.set $liveStackBytes (i32.const 0)))

  ;; Resume an open fence. Return 1 if its body consumes the whole chunk.
  ;; The length register stores block-quote depth in its upper half.
  ;; The language register stores list indentation in its upper half and
  ;; uses bit 15 to mark a lexer that has run and needs resuming.
  ;; $streamChunk resumes the outer fence. $markdownCodeRange resumes nested
  ;; fences from the next depth's registers.
  (func $markdownStreamResume (result i32)
    (local $after i32)
    (local $close i32)
    (local $fence i32)
    (local $lang i32)
    (local $len i32)
    (local $lineEnd i32)
    (local $quotes i32)
    (local $reg i32)
    (local $ended i32)
    (if (global.get $markdownDepth)
      (then
        (local.set $reg (call $markdownFenceSlot (global.get $markdownDepth)))
        (local.set $fence (i32.load (local.get $reg)))
        (local.set $len (i32.load offset=4 (local.get $reg)))
        (local.set $reg (i32.load offset=8 (local.get $reg))))
      (else
        (local.set $fence (global.get $markdownStreamFence))
        (local.set $len (global.get $markdownStreamFenceLen))
        (local.set $reg (global.get $markdownStreamLang))))
    (if (i32.eqz (local.get $fence))
      (then (return (i32.const 0))))
    ;; pseudo fence bytes 1 and 2: an MDX ESM block or JSX tag, which a
    ;; blank line ends
    (if (i32.lt_u (local.get $fence) (i32.const 3))
      (then (return (call $mdxEsmResume (local.get $fence) (local.get $reg)))))
    (local.set $lang (i32.and (local.get $reg) (i32.const 0x7fff)))
    (local.set $quotes (i32.shr_u (local.get $len) (i32.const 16)))
    (local.set $close
      (call $markdownFenceClose
        (global.get $ptr)
        (local.get $fence)
        (i32.and (local.get $len) (i32.const 0xffff))
        (local.get $quotes)
        (i32.shr_u (local.get $reg) (i32.const 16))))
    (local.set $ended (global.get $markdownFenceEnded))
    (call $markdownFenceBody
      (local.get $lang)
      (global.get $ptr)
      (local.get $close)
      (local.get $quotes)
      (i32.ne (i32.and (local.get $reg) (i32.const 0x8000)) (i32.const 0)))
    (if (i32.eq (local.get $close) (global.get $end))
      (then
        ;; still open: the body's stream state stays live for the next chunk
        (if (i32.and (i32.ne (local.get $lang) (i32.const 0)) (global.get $markdownBodyRan))
          (then
            (call $markdownFenceSet
              (local.get $fence)
              (local.get $len)
              (i32.or (local.get $reg) (i32.const 0x8000)))))
        (return (i32.const 1))))
    ;; closed in this chunk: whatever the body left open is finished text
    (call $markdownClearEmbeddedStream)
    (global.set $ptr (local.get $close))
    (if (i32.eqz (local.get $ended))
      (then (call $markdownFenceCloser (local.get $quotes))))
    ;; a nested body records its own fences one depth down, so the registers
    ;; at this depth still describe the fence being closed
    (call $markdownFenceSet (i32.const 0) (i32.const 0) (i32.const 0))
    (call $markdownFenceClearDeeper)
    (i32.const 0))

  (func $markdownPlainEnd (param $p i32) (result i32)
    (local $hits v128)
    (local $mask i32)
    (local $w v128)
    (block $tail
      (loop $wide
        (br_if $tail (i32.lt_u (i32.sub (global.get $end) (local.get $p)) (i32.const 16)))
        (local.set $w (v128.load (local.get $p)))
        (local.set $hits
          (v128.or
            (i8x16.eq (local.get $w) (i8x16.splat (i32.const 10)))
            (i8x16.eq (local.get $w) (i8x16.splat (i32.const 13)))))
        (local.set $hits
          (v128.or
            (local.get $hits)
            (v128.or
              (i8x16.eq (local.get $w) (i8x16.splat (i32.const "<")))
              (i8x16.eq (local.get $w) (i8x16.splat (i32.const "["))))))
        (local.set $hits
          (v128.or
            (local.get $hits)
            (v128.or
              (i8x16.eq (local.get $w) (i8x16.splat (i32.const "`")))
              (i8x16.eq (local.get $w) (i8x16.splat (i32.const 92))))))
        (local.set $hits
          (v128.or
            (local.get $hits)
            (v128.or
              (i8x16.eq (local.get $w) (i8x16.splat (i32.const "*")))
              (i8x16.eq (local.get $w) (i8x16.splat (i32.const "_"))))))
        (local.set $hits
          (v128.or
            (local.get $hits)
            (v128.or
              (i8x16.eq (local.get $w) (i8x16.splat (i32.const "|")))
              (i8x16.eq (local.get $w) (i8x16.splat (i32.const "~"))))))
        (local.set $mask (i8x16.bitmask (local.get $hits)))
        (if (local.get $mask)
          (then (return (i32.add (local.get $p) (i32.ctz (local.get $mask))))))
        (local.set $p (i32.add (local.get $p) (i32.const 16)))
        (br $wide)))
    (block $done
      (loop $scalar
        (br_if $done (i32.ge_u (local.get $p) (global.get $end)))
        (local.set $mask (i32.load8_u (local.get $p)))
        (br_if $done (byteset.get "\0a\0d*<[\5c_`|~" (local.get $mask)))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $scalar)))
    (local.get $p))

  ;; Find the end of inline HTML starting at $lhs on a line ending at $lineEnd.
  ;; Return lhs+1 if the next byte rules out a tag. Return 0 if a tag could
  ;; start but has no closer on this line. The caller then skips later `<`
  ;; bytes without rescanning, keeping repeated failures linear.
  ;; Bound quoted attributes to the line. Extend script/style tags through
  ;; their closing tag or $end so the HTML lexer receives the raw-text body.
  (func $markdownHtmlEnd (param $lhs i32) (param $lineEnd i32) (result i32)
    (local $p i32)
    (local $q i32)
    (local $c i32)
    (local $kind i32)
    (local.set $p (i32.add (local.get $lhs) (i32.const 1)))
    (if (i32.ge_u (local.get $p) (global.get $end))
      (then (return (local.get $p))))
    (local.set $c (i32.load8_u (local.get $p)))
    (if
      (i32.eqz
        (i32.or
          (i32.eq (local.get $c) (i32.const "/"))
          (i32.or
            (i32.eq (local.get $c) (i32.const "!"))
            (i32.or
              (i32.eq (local.get $c) (i32.const "?"))
              (i32.or
                (call $lexIsIdentStart (local.get $c))
                (i32.eq (local.get $c) (i32.const ":")))))))
      (then (return (local.get $p))))
    ;; HTML comments need their real terminator, not the first `>`.
    (if
      (i32.and
        (i32.le_u (i32.add (local.get $lhs) (i32.const 4)) (global.get $end))
        (i32.eq (i32.load (local.get $lhs)) (i32.const "<!--")))
      (then
        (local.set $p (i32.add (local.get $lhs) (i32.const 4)))
        (if
          (i32.and
            (i32.lt_u (local.get $p) (global.get $end))
            (i32.eq (i32.load8_u (local.get $p)) (i32.const ">")))
          (then (return (i32.add (local.get $p) (i32.const 1)))))
        (if
          (i32.and
            (i32.lt_u (i32.add (local.get $p) (i32.const 1)) (global.get $end))
            (i32.eq (i32.load16_u (local.get $p)) (i32.const "->")))
          (then (return (i32.add (local.get $p) (i32.const 2)))))
        ;; hop dash to dash with SIMD; a terminator must start with `-`
        (block $commentDone
          (loop $comment
            (local.set $p (call $lexFindByte (local.get $p) (i32.const "-")))
            (br_if $commentDone (i32.ge_u (local.get $p) (global.get $end)))
            (if
              (i32.and
                (i32.le_u (i32.add (local.get $p) (i32.const 3)) (global.get $end))
                (i32.eq (i32.and (i32.load (local.get $p)) (i32.const 0xffffff)) (i32.const "-->")))
              (then (return (i32.add (local.get $p) (i32.const 3)))))
            (local.set $p (i32.add (local.get $p) (i32.const 1)))
            (br $comment)))
        (return (global.get $end))))
    ;; no `>` left on the line: nothing at or after $p can close a tag
    (if
      (i32.ge_u
        (call $scanFindSpecial
          (local.get $p)
          (local.get $lineEnd)
          (i32.const ">")
          (i32.const 0)
          (i32.const 0))
        (local.get $lineEnd))
      (then (return (i32.const 0))))
    (block $closed
      (loop $l
        (if (i32.ge_u (local.get $p) (local.get $lineEnd))
          (then (return (i32.const 0))))
        (local.set $c (i32.load8_u (local.get $p)))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br_if $closed (i32.eq (local.get $c) (i32.const ">")))
        (if (i32.or (i32.eq (local.get $c) (i32.const 34)) (i32.eq (local.get $c) (i32.const 39)))
          (then
            ;; hop to the closing quote with SIMD, bounded to the line
            (local.set $p
              (call $scanFindSpecial
                (local.get $p)
                (local.get $lineEnd)
                (local.get $c)
                (i32.const 0)
                (i32.const 0)))
            (if (i32.ge_u (local.get $p) (local.get $lineEnd))
              (then (return (i32.const 0))))
            (local.set $p (i32.add (local.get $p) (i32.const 1)))))
        (br $l)))
    ;; raw-text elements: run through the close tag the HTML lexer will stop at
    (if (call $lexIsIdentStart (i32.load8_u offset=1 (local.get $lhs)))
      (then
        (local.set $kind
          (call $rawTextKind
            (i32.add (local.get $lhs) (i32.const 1))
            (call $htmlNameEnd (i32.add (local.get $lhs) (i32.const 1)))))
        (if (local.get $kind)
          (then
            (local.set $q (local.get $p))
            (block $rawDone
              (loop $raw
                (local.set $q (call $lexFindByte (local.get $q) (i32.const "<")))
                (br_if $rawDone (i32.ge_u (local.get $q) (global.get $end)))
                (if (call $isRawTextClose (local.get $q) (local.get $kind))
                  (then
                    (local.set $q (call $lexFindByte (local.get $q) (i32.const ">")))
                    (if (i32.lt_u (local.get $q) (global.get $end))
                      (then (return (i32.add (local.get $q) (i32.const 1)))))
                    (return (global.get $end))))
                (local.set $q (i32.add (local.get $q) (i32.const 1)))
                (br $raw)))
            (return (global.get $end))))))
    (local.get $p))

  ;; End (just past `>`) of a CommonMark autolink opening at the `<` at $lhs,
  ;; or 0. A URI autolink is a scheme - a letter, then 1-31 letters, digits,
  ;; `+`, `.`, or `-` - a colon, and bytes other than blanks, controls, `<`,
  ;; and `>`; an email autolink is `local@domain`, approximated with the
  ;; usual address bytes. Both stay on one line, and both take precedence
  ;; over inline HTML, which cannot name a tag with `:` or `@`.
  (func $markdownAutolinkEnd (param $lhs i32) (param $lineEnd i32) (result i32)
    (local $c i32)
    (local $p i32)
    (local.set $p (i32.add (local.get $lhs) (i32.const 1)))
    ;; the scheme, or an email's local part: ASCII letters, the range `+`
    ;; through `9` (digits, `+`, `-`, `.`, and also `,` and `/`), `_`, and
    ;; non-ASCII bytes - one range test instead of four compares. A tag name
    ;; ends this loop within a few bytes, at a blank or `>`.
    (block $wordDone
      (loop $word
        (br_if $wordDone (i32.ge_u (local.get $p) (local.get $lineEnd)))
        (local.set $c (i32.load8_u (local.get $p)))
        (br_if $wordDone
          (i32.eqz
            (i32.or
              (i32.or
                (i32.le_u
                  (i32.sub (i32.or (local.get $c) (i32.const 32)) (i32.const "a"))
                  (i32.const 25))
                (i32.le_u (i32.sub (local.get $c) (i32.const "+")) (i32.const 14)))
              (i32.or
                (i32.eq (local.get $c) (i32.const "_"))
                (i32.ge_u (local.get $c) (i32.const 0x80))))))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $word)))
    (if (i32.ge_u (local.get $p) (local.get $lineEnd))
      (then (return (i32.const 0))))
    (local.set $c (i32.load8_u (local.get $p)))
    (if
      (i32.and
        (i32.eq (local.get $c) (i32.const ":"))
        (i32.and
          (i32.le_u
            (i32.sub (i32.sub (local.get $p) (local.get $lhs)) (i32.const 3))
            (i32.const 30))
          (i32.le_u
            (i32.sub
              (i32.or (i32.load8_u offset=1 (local.get $lhs)) (i32.const 32))
              (i32.const "a"))
            (i32.const 25))))
      (then
        (block $uriDone
          (loop $uri
            (local.set $p (i32.add (local.get $p) (i32.const 1)))
            (br_if $uriDone (i32.ge_u (local.get $p) (local.get $lineEnd)))
            (local.set $c (i32.load8_u (local.get $p)))
            (if (i32.eq (local.get $c) (i32.const ">"))
              (then (return (i32.add (local.get $p) (i32.const 1)))))
            (br_if $uriDone
              (i32.or
                (i32.le_u (local.get $c) (i32.const 32))
                (i32.or
                  (i32.eq (local.get $c) (i32.const "<"))
                  (i32.eq (local.get $c) (i32.const 127)))))
            (br $uri)))
        (return (i32.const 0))))
    ;; email: a non-empty local part, `@`, a non-empty domain, then `>`
    (if
      (i32.or
        (i32.ne (local.get $c) (i32.const "@"))
        (i32.eq (local.get $p) (i32.add (local.get $lhs) (i32.const 1))))
      (then (return (i32.const 0))))
    (local.set $c (local.get $p))
    (block $domainDone
      (loop $domain
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br_if $domainDone (i32.ge_u (local.get $p) (local.get $lineEnd)))
        (br_if $domainDone
          (i32.eqz
            (i32.or
              (call $markdownIsAlnum (i32.load8_u (local.get $p)))
              (i32.or
                (i32.eq (i32.load8_u (local.get $p)) (i32.const "."))
                (i32.eq (i32.load8_u (local.get $p)) (i32.const "-"))))))
        (br $domain)))
    (if
      (i32.and
        (i32.gt_u (local.get $p) (i32.add (local.get $c) (i32.const 1)))
        (i32.and
          (i32.lt_u (local.get $p) (local.get $lineEnd))
          (i32.eq (i32.load8_u (local.get $p)) (i32.const ">"))))
      (then (return (i32.add (local.get $p) (i32.const 1)))))
    (i32.const 0))

  ;; Match an image inside a link: `[![alt](src)](href)`.
  ;; Check this before generic links. If the whole construct fits on the
  ;; line, emit the image inside the link and return the end after `)`.
  ;; Otherwise emit nothing and return 0.
  (func $markdownImageLink (param $lhs i32) (param $lineEnd i32) (param $alt i32) (result i32)
    (local $src i32)
    (local $href i32)
    (if
      (i32.or
        (i32.ge_u (i32.add (local.get $lhs) (i32.const 3)) (local.get $lineEnd))
        (i32.ne (i32.load16_u offset=1 (local.get $lhs)) (i32.const "![")))
      (then (return (i32.const 0))))
    ;; each of `](`, `)](`, and `)` must follow on the line
    (if (i32.lt_u
          (call $scanFindSpecial (i32.add (local.get $lhs) (i32.const 3)) (local.get $alt) (i32.const "[") (i32.const 0) (i32.const 0))
          (local.get $alt))
      (then (return (i32.const 0))))
    (if
      (i32.or
        (i32.ge_u (i32.add (local.get $alt) (i32.const 1)) (local.get $lineEnd))
        (i32.ne (i32.load8_u offset=1 (local.get $alt)) (i32.const "(")))
      (then (return (i32.const 0))))
    (local.set $src
      (call $scanFindSpecial
        (i32.add (local.get $alt) (i32.const 2))
        (local.get $lineEnd)
        (i32.const ")")
        (i32.const 0)
        (i32.const 0)))
    (if
      (i32.or
        (i32.ge_u (i32.add (local.get $src) (i32.const 2)) (local.get $lineEnd))
        (i32.ne (i32.load16_u offset=1 (local.get $src)) (i32.const "](")))
      (then (return (i32.const 0))))
    (local.set $href
      (call $scanFindSpecial
        (i32.add (local.get $src) (i32.const 3))
        (local.get $lineEnd)
        (i32.const ")")
        (i32.const 0)
        (i32.const 0)))
    (if (i32.ge_u (local.get $href) (local.get $lineEnd))
      (then (return (i32.const 0))))
    (call $emitTok
      (enum.get $Token.punctuation.bracket)
      (local.get $lhs)
      (i32.add (local.get $lhs) (i32.const 1)))
    (call $emitTok
      (enum.get $Token.none)
      (i32.add (local.get $lhs) (i32.const 1))
      (i32.add (local.get $lhs) (i32.const 2)))
    (call $markdownLink (i32.add (local.get $lhs) (i32.const 2)) (local.get $alt) (local.get $src))
    (call $markdownLinkTail (i32.add (local.get $src) (i32.const 1)) (local.get $href))
    (i32.add (local.get $href) (i32.const 1)))

  ;; Emit the link `[text](uri)` whose `[` is at $lhs, `]` at $close, and
  ;; `)` at $rhs.
  (func $markdownLink (param $lhs i32) (param $close i32) (param $rhs i32)
    (call $emitTok
      (enum.get $Token.punctuation.bracket)
      (local.get $lhs)
      (i32.add (local.get $lhs) (i32.const 1)))
    (call $emitTok
      (enum.get $Token.link_text)
      (i32.add (local.get $lhs) (i32.const 1))
      (local.get $close))
    (call $markdownLinkTail (local.get $close) (local.get $rhs)))

  ;; Emit a link's `](uri)`: `]` at $close, `)` at $rhs.
  (func $markdownLinkTail (param $close i32) (param $rhs i32)
    (call $emitTok
      (enum.get $Token.punctuation.bracket)
      (local.get $close)
      (i32.add (local.get $close) (i32.const 2)))
    (call $emitTok
      (enum.get $Token.link_uri)
      (i32.add (local.get $close) (i32.const 2))
      (local.get $rhs))
    (call $emitTok
      (enum.get $Token.punctuation.bracket)
      (local.get $rhs)
      (i32.add (local.get $rhs) (i32.const 1))))

  ;; Remember delimiter widths with no closer on this line so repeated
  ;; unmatched openers only scan to the end once. A cached miss holds only
  ;; for scans that start in [$markdownNoCloseFrom, $markdownNoCloseTick]:
  ;; a backtick between two scan starts can pair into a different code span,
  ;; which may hide or reveal a closer.
  (global $markdownNoCloseLine (mut i32) (i32.const 0))
  (global $markdownNoCloseMask (mut i32) (i32.const 0))
  (global $markdownNoCloseFrom (mut i32) (i32.const 0))
  (global $markdownNoCloseTick (mut i32) (i32.const 0))

  ;; The next $c or backtick in [$p,$stop), or $stop - one SIMD comparison
  ;; pair per 16 bytes. Wide loads may pass $stop into the buffer slack;
  ;; matches there are clamped away.
  (func $markdownFindEither (param $p i32) (param $stop i32) (param $c i32) (result i32)
    (local $mask i32)
    (local $w v128)
    (if (i32.ge_u (local.get $p) (local.get $stop))
      (then (return (local.get $stop))))
    (block $done
      (loop $simd
        (local.set $w (v128.load (local.get $p)))
        (local.set $mask
          (i8x16.bitmask
            (v128.or
              (i8x16.eq (local.get $w) (i8x16.splat (local.get $c)))
              (i8x16.eq (local.get $w) (i8x16.splat (i32.const "`"))))))
        (if (local.get $mask)
          (then
            (local.set $p (i32.add (local.get $p) (i32.ctz (local.get $mask))))
            (br $done)))
        (local.set $p (i32.add (local.get $p) (i32.const 16)))
        (br_if $simd (i32.lt_u (local.get $p) (local.get $stop)))))
    (select (local.get $p) (local.get $stop) (i32.lt_u (local.get $p) (local.get $stop))))

  ;; End of the emphasis opened at $lhs by $count (1 to 3) `$c` markers
  ;; (`*`, `_` or `~`) and closed by a run of at least $count markers (exactly
  ;; $count for `~`) on the line [.., $lineEnd), or 0. $open is the end of the
  ;; opener run, which may be longer than $count. A marker inside a code span
  ;; never closes, a run never opens before a blank nor closes after one, and
  ;; a `_` run neither opens glued to a preceding alphanumeric byte nor closes
  ;; before one.
  (func $markdownEmphasisEnd (param $lhs i32) (param $c i32) (param $count i32) (param $open i32) (param $lineEnd i32) (result i32)
    (local $p i32)
    (local $q i32)
    (local $run i32)
    (local $slashes i32)
    (local $mask i32)
    (local $tick i32)
    (local.set $p (local.get $open))
    (if
      (i32.or
        (i32.ge_u (local.get $p) (local.get $lineEnd))
        (call $lexIsSpace (i32.load8_u (local.get $p))))
      (then (return (i32.const 0))))
    (if (i32.eq (local.get $c) (i32.const "_"))
      (then
        ;; `_` opens only when not glued to a preceding alphanumeric byte, so
        ;; `snake_case_name` stays plain. The byte before the chunk start is
        ;; a line break, which never flanks.
        (if
          (i32.and
            (i32.gt_u (local.get $lhs) (global.get $srcBase))
            (call $markdownIsAlnum (i32.load8_u (i32.sub (local.get $lhs) (i32.const 1)))))
          (then (return (i32.const 0))))))
    (local.set $mask (i32.shl (i32.const 1) (i32.add (local.get $count)
      (select (i32.const 3)
        (select (i32.const 6) (i32.const 0) (i32.eq (local.get $c) (i32.const "~")))
        (i32.eq (local.get $c) (i32.const "_"))))))
    (if (i32.or
          (i32.ne (global.get $markdownNoCloseLine) (local.get $lineEnd))
          (i32.or
            (i32.lt_u (local.get $p) (global.get $markdownNoCloseFrom))
            (i32.gt_u (local.get $p) (global.get $markdownNoCloseTick))))
      (then
        (global.set $markdownNoCloseLine (local.get $lineEnd))
        (global.set $markdownNoCloseMask (i32.const 0))
        (global.set $markdownNoCloseFrom (local.get $p))
        (global.set $markdownNoCloseTick (local.get $lineEnd))))
    (if (i32.and (global.get $markdownNoCloseMask) (local.get $mask))
      (then (return (i32.const 0))))
    (local.set $tick (local.get $lineEnd))
    (loop $em
      ;; hop to the next marker or backtick with SIMD, bounded to the line
      (local.set $p (call $markdownFindEither (local.get $p) (local.get $lineEnd) (local.get $c)))
      (if (i32.ge_u (local.get $p) (local.get $lineEnd))
        (then
          (global.set $markdownNoCloseMask (i32.or (global.get $markdownNoCloseMask) (local.get $mask)))
          (global.set $markdownNoCloseFrom (local.get $open))
          (if (i32.lt_u (local.get $tick) (global.get $markdownNoCloseTick))
            (then (global.set $markdownNoCloseTick (local.get $tick))))
          (return (i32.const 0))))
      ;; A code span hides the markers inside it: resume after the span, or
      ;; after an unmatched backtick run, which is literal text.
      (if (i32.eq (i32.load8_u (local.get $p)) (i32.const "`"))
        (then
          (if (i32.eq (local.get $tick) (local.get $lineEnd))
            (then (local.set $tick (local.get $p))))
          (local.set $q (call $markdownCodeSpanEnd (local.get $p) (local.get $lineEnd)))
          (local.set $p
            (if (result i32) (local.get $q)
              (then (local.get $q))
              (else (call $markdownRunEnd (local.get $p) (local.get $lineEnd)))))
          (br $em)))
      (local.set $run (call $markdownRunEnd (local.get $p) (local.get $lineEnd)))
      (local.set $slashes (local.get $p))
      (loop $escapes
        (if (i32.eq (i32.load8_u (i32.sub (local.get $slashes) (i32.const 1))) (i32.const 92))
          (then
            (local.set $slashes (i32.sub (local.get $slashes) (i32.const 1)))
            (br $escapes))))
      (local.set $p (i32.add (local.get $p) (i32.and (i32.sub (local.get $p) (local.get $slashes)) (i32.const 1))))
      (local.set $q (i32.add (local.get $p) (local.get $count)))
      (if (i32.or
            (i32.gt_u (local.get $q) (local.get $run))
            (i32.or
              (i32.and (i32.eq (local.get $c) (i32.const "~")) (i32.ne (local.get $q) (local.get $run)))
              (call $lexIsSpace (i32.load8_u (i32.sub (local.get $p) (i32.const 1))))))
        (then
          (local.set $p (local.get $run))
          (br $em)))
      ;; `_` cannot close right before an ASCII letter or digit, so
      ;; `_private_method` stays plain. A non-ASCII byte after it is taken as
      ;; punctuation: `_word_—` and `_word_’s` are far more common than a
      ;; non-ASCII letter glued to the closer.
      (if
        (i32.or
            (i32.ne (local.get $c) (i32.const "_"))
            (i32.or
              (i32.ge_u (local.get $q) (local.get $lineEnd))
              (i32.or
                (i32.ge_u (i32.load8_u (local.get $q)) (i32.const 0x80))
                (i32.eqz (call $markdownIsAlnum (i32.load8_u (local.get $q)))))))
        (then (return (local.get $q))))
      (local.set $p (local.get $run))
      (br $em))
    (i32.const 0))

  (global $markdownHtmlAt (mut i32) (i32.const 0))

  (func $markdownHtmlRange (param $from i32) (param $to i32)
    (local $save i32)
    (global.set $markdownHtmlAt (local.get $to))
    (if (global.get $externalEmbedding)
      (then
        (drop
          (call $embedLanguage
            (enum.get $Language.html) (local.get $from) (local.get $to)
            (i32.const -1) (i32.const -3)))
        (global.set $ptr (local.get $to))
        (return)))
    (local.set $save (global.get $end))
    (global.set $end (local.get $to))
    (global.set $ptr (local.get $from))
    (call $hlHtml)
    (global.set $end (local.get $save))
    (global.set $ptr (local.get $to)))

  (func $markdownYamlRange (param $from i32) (param $to i32)
    (local $save i32)
    (if (global.get $externalEmbedding)
      (then
        (call $embedRegion
          (i32.const 4) (local.get $from) (local.get $to)
          (select (i32.const 1) (i32.const -1) (global.get $streaming)))
        (global.set $ptr (local.get $to))
        (return)))
    (local.set $save (global.get $end))
    (global.set $end (local.get $to))
    (global.set $ptr (local.get $from))
    (call $hlYaml)
    (global.set $end (local.get $save))
    (global.set $ptr (local.get $to)))

  (func $hlMarkdown
    (local $body i32)
    (local $c i32)
    (local $close i32)
    (local $count i32)
    (local $fence i32)
    (local $fenceLen i32)
    (local $ended i32)
    (local $hasList i32)
    (local $indentBase i32)
    (local $indent i32)
    (local $htmlEnd i32)
    (local $info i32)
    (local $lang i32)
    (local $lhs i32)
    ;; End of the line the cursor is on, computed lazily. Valid only while
    ;; $ptr stays below it; every user re-derives it once $ptr reaches or
    ;; passes it. Within one call $ptr only moves forward and $end is restored
    ;; around embedded ranges, so a value below the cache never crosses CR/LF.
    (local $lineCache i32)
    (local $lineEnd i32)
    (local $lineStart i32)
    ;; Cache failed scans on this line. No tag closes before $htmlNoClose.
    ;; No link starting before $linkNoClose can complete.
    ;; These bounds expire as the cursor advances and prevent repeated scans
    ;; to the line end for sequences of `<` or `[`.
    (local $htmlNoClose i32)
    (local $linkNoClose i32)
    (local $linkClose i32)
    (local $p i32)
    (local $q i32)
    ;; block-quote markers seen on the current line; a fence opened behind
    ;; them closes only behind the same prefix
    (local $quotes i32)
    (call $lexEmitLeadingContinuation)
    ;; Each stream chunk is rewritten at the same base address, so a line-end
    ;; cache restored from an earlier chunk points into unrelated bytes and
    ;; may exceed the new $end. Start every call with the cache invalid.
    (local.set $lineCache (i32.const 0))
    (local.set $htmlNoClose (i32.const 0))
    (local.set $linkNoClose (i32.const 0))
    (local.set $linkClose (i32.const 0))
    (global.set $markdownNoCloseLine (i32.const 0))
    (local.set $quotes (i32.const 0))

    ;; YAML front matter is recognized only at the beginning of the source and
    ;; only when the opener occupies its own line. Every stream chunk starts
    ;; at $srcBase, so streaming also demands the first chunk: otherwise a
    ;; thematic break `---` mid-document would open front matter.
    (local.set $body (call $frontMatterOpen))
    (if (local.get $body)
      (then
        (call $emitTok
          (enum.get $Token.punctuation.special)
          (global.get $ptr)
          (local.get $body))
        (local.set $close (call $frontMatterClose (local.get $body)))
        (call $markdownYamlRange (local.get $body) (local.get $close))
        (if (i32.and (global.get $streaming) (i32.eq (local.get $close) (global.get $end)))
          (then
            (call $streamSetRegion (i32.const 4))
            (global.set $streamRegionStarted (i32.const 1)))
          (else
            (if (global.get $streaming)
              (then (call $markdownClearEmbeddedStream)))))
        (call $frontMatterCloser (local.get $close))))

    (local.set $lineStart
      (i32.or
        (i32.eq (global.get $ptr) (global.get $srcBase))
        (i32.and
          (i32.gt_u (global.get $ptr) (global.get $srcBase))
          (i32.or
            (i32.eq (i32.load8_u (i32.sub (global.get $ptr) (i32.const 1))) (i32.const 10))
            (i32.eq (i32.load8_u (i32.sub (global.get $ptr) (i32.const 1))) (i32.const 13))))))
    (local.set $indentBase (global.get $ptr))

    (block $done
      (loop $next
        (br_if $done (i32.ge_u (global.get $ptr) (global.get $end)))
        (local.set $lhs (global.get $ptr))
        (local.set $c (i32.load8_u (global.get $ptr)))

        ;; Newline bytes are gaps and reset block-prefix recognition.
        (if (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13)))
          (then
            (global.set $ptr (i32.add (local.get $lhs) (i32.const 1)))
            (if
              (i32.and
                (i32.eq (local.get $c) (i32.const 13))
                (i32.eq (call $templateByte (global.get $ptr)) (i32.const 10)))
              (then (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))
            (call $emitGap (local.get $lhs) (global.get $ptr))
            (local.set $lineStart (i32.const 1))
            (local.set $quotes (i32.const 0))
            (local.set $hasList (i32.const 0))
            (local.set $indentBase (global.get $ptr))
            (br $next)))

        (if (local.get $lineStart)
          (then
            ;; Up to three leading spaces retain line-start meaning.
            (if (i32.eq (local.get $c) (i32.const 32))
              (then
                (local.set $count (i32.const 0))
                (block $indentDone
                  (loop $indent
                    (br_if $indentDone (i32.ge_u (global.get $ptr) (global.get $end)))
                    (br_if $indentDone (i32.ne (i32.load8_u (global.get $ptr)) (i32.const 32)))
                    (br_if $indentDone (i32.ge_u (local.get $count) (i32.const 3)))
                    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                    (local.set $count (i32.add (local.get $count) (i32.const 1)))
                    (br $indent)))
                (call $emitGap (local.get $lhs) (global.get $ptr))
                (br $next)))

            ;; Block quote marker. Keeping line-start state accepts nested `>
            ;; >`.
            (if (i32.eq (local.get $c) (i32.const ">"))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (call $emitTok (enum.get $Token.punctuation.markup) (local.get $lhs) (global.get $ptr))
                (local.set $quotes (i32.add (local.get $quotes) (i32.const 1)))
                (local.set $hasList (i32.const 0))
                (local.set $indentBase
                  (i32.add (global.get $ptr)
                    (i32.and
                      (i32.lt_u (global.get $ptr) (global.get $end))
                      (i32.eq (i32.load8_u (global.get $ptr)) (i32.const 32)))))
                (br $next)))

            ;; ATX heading.
            (if (i32.eq (local.get $c) (i32.const "#"))
              (then
                (local.set $p (global.get $ptr))
                (block $hashDone
                  (loop $hash
                    (br_if $hashDone (i32.ge_u (local.get $p) (global.get $end)))
                    (br_if $hashDone (i32.ne (i32.load8_u (local.get $p)) (i32.const "#")))
                    (local.set $p (i32.add (local.get $p) (i32.const 1)))
                    (br $hash)))
                (if
                  (i32.and
                    (i32.le_u (i32.sub (local.get $p) (global.get $ptr)) (i32.const 6))
                    (i32.and
                      (i32.lt_u (local.get $p) (global.get $end))
                      (call $lexIsSpace (i32.load8_u (local.get $p)))))
                  (then
                    (call $emitTok
                      (enum.get $Token.title)
                      (global.get $ptr)
                      (local.get $p))
                    (global.set $ptr (local.get $p))
                    (local.set $lineEnd (call $markdownLineEnd (global.get $ptr)))
                    ;; The blanks after the marker are line-bounded: an empty
                    ;; heading must not eat the newline and take the next line
                    ;; as its title.
                    (local.set $p (global.get $ptr))
                    (block $blankDone
                      (loop $blank
                        (br_if $blankDone (i32.ge_u (global.get $ptr) (local.get $lineEnd)))
                        (br_if $blankDone (i32.eqz (call $lexIsSpace (i32.load8_u (global.get $ptr)))))
                        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                        (br $blank)))
                    (call $emitGap (local.get $p) (global.get $ptr))
                    (call $emitTok (enum.get $Token.title) (global.get $ptr) (local.get $lineEnd))
                    (global.set $ptr (local.get $lineEnd))
                    (local.set $lineStart (i32.const 0))
                    (br $next)))))

            ;; Fenced code block. A supported info-string language delegates the
            ;; bounded body to its lexer; unknown languages remain text.literal.
            ;; A closing fence starts a line and is at least the opener's
            ;; length.
            (if
              (i32.or
                (i32.eq (local.get $c) (i32.const "`"))
                (i32.eq (local.get $c) (i32.const "~")))
              (then
                (local.set $fence (local.get $c))
                (local.set $p (global.get $ptr))
                (block $openRunDone
                  (loop $openRun
                    (br_if $openRunDone (i32.ge_u (local.get $p) (global.get $end)))
                    (br_if $openRunDone (i32.ne (i32.load8_u (local.get $p)) (local.get $fence)))
                    (local.set $p (i32.add (local.get $p) (i32.const 1)))
                    (br $openRun)))
                (local.set $fenceLen (i32.sub (local.get $p) (global.get $ptr)))
                (if $fenceOpen (i32.ge_u (local.get $fenceLen) (i32.const 3))
                  (then
                    (local.set $lineEnd (call $markdownLineEnd (global.get $ptr)))
                    (if (i32.eq (local.get $fence) (i32.const "`"))
                      (then
                        (br_if $fenceOpen
                          (i32.lt_u
                            (call $scanFindSpecial
                              (local.get $p)
                              (local.get $lineEnd)
                              (i32.const "`")
                              (i32.const 0)
                              (i32.const 0))
                            (local.get $lineEnd)))))
                    (local.set $q (local.get $p))
                    (block $infoStart
                      (loop $infoSpace
                        (br_if $infoStart (i32.ge_u (local.get $q) (local.get $lineEnd)))
                        (br_if $infoStart (i32.eqz (call $lexIsSpace (i32.load8_u (local.get $q)))))
                        (local.set $q (i32.add (local.get $q) (i32.const 1)))
                        (br $infoSpace)))
                    ;; Pandoc and Quarto brace the language: `{python}`,
                    ;; `{.rust}`, `{r, echo=FALSE}`.
                    (if
                      (i32.and
                        (i32.lt_u (local.get $q) (local.get $lineEnd))
                        (i32.eq (i32.load8_u (local.get $q)) (i32.const "{")))
                      (then
                        (local.set $q (i32.add (local.get $q) (i32.const 1)))
                        (if
                          (i32.and
                            (i32.lt_u (local.get $q) (local.get $lineEnd))
                            (i32.eq (i32.load8_u (local.get $q)) (i32.const ".")))
                          (then (local.set $q (i32.add (local.get $q) (i32.const 1)))))))
                    (local.set $info (local.get $q))
                    ;; The language word also ends at attributes glued to it:
                    ;; rustdoc `rust,ignore`, VitePress `js{4}` and
                    ;; `ts:line-numbers`. No alias contains these bytes.
                    (block $infoDone
                      (loop $infoWord
                        (br_if $infoDone (i32.ge_u (local.get $q) (local.get $lineEnd)))
                        (local.set $c (i32.load8_u (local.get $q)))
                        (br_if $infoDone (call $lexIsSpace (local.get $c)))
                        (br_if $infoDone
                          (i32.or
                            (i32.or
                              (i32.eq (local.get $c) (i32.const ","))
                              (i32.eq (local.get $c) (i32.const ":")))
                            (i32.or
                              (i32.eq (local.get $c) (i32.const "{"))
                              (i32.eq (local.get $c) (i32.const "}")))))
                        (local.set $q (i32.add (local.get $q) (i32.const 1)))
                        (br $infoWord)))
                    (local.set $lang (call $embedLanguageByName (local.get $info) (local.get $q)))
                    (local.set $indent
                      (call $markdownEncodeFenceIndent
                        (i32.sub (global.get $ptr) (local.get $indentBase))
                        (local.get $hasList)))
                    (local.set $body (call $markdownAfterLine (local.get $lineEnd)))
                    (call $emitTok
                      (enum.get $Token.punctuation.delimiter)
                      (global.get $ptr)
                      (local.get $body))
                    (local.set $close
                      (call $markdownFenceClose
                        (local.get $body)
                        (local.get $fence)
                        (local.get $fenceLen)
                        (local.get $quotes)
                        (local.get $indent)))
                    (local.set $ended (global.get $markdownFenceEnded))
                    (call $markdownFenceBody
                      (local.get $lang)
                      (local.get $body)
                      (local.get $close)
                      (local.get $quotes)
                      (i32.const 0))
                    (if (global.get $streaming)
                      (then
                        (if (i32.eq (local.get $close) (global.get $eof))
                          (then
                            ;; the body continues in the next chunk: whatever
                            ;; its lexer left open stays live, and the registers
                            ;; record the fence - run length in the low half,
                            ;; block-quote depth above, and bit 15 of the
                            ;; language once the body's lexer has run
                            (call $markdownFenceSet
                              (local.get $fence)
                              (i32.or
                                (select
                                  (i32.const 0xffff)
                                  (local.get $fenceLen)
                                  (i32.gt_u (local.get $fenceLen) (i32.const 0xffff)))
                                (i32.shl
                                  (select
                                    (i32.const 0x7fff)
                                    (local.get $quotes)
                                    (i32.gt_u (local.get $quotes) (i32.const 0x7fff)))
                                  (i32.const 16)))
                              (i32.or
                                (i32.or (local.get $lang) (i32.shl (local.get $indent) (i32.const 16)))
                                (select
                                  (i32.const 0x8000)
                                  (i32.const 0)
                                  (i32.and
                                    (i32.ne (local.get $lang) (i32.const 0))
                                    (global.get $markdownBodyRan))))))
                          (else
                            ;; the block closed in this chunk: a construct its
                            ;; body left open, and fences left open at deeper
                            ;; depths, are finished text
                            (call $markdownClearEmbeddedStream)
                            (call $markdownFenceClearDeeper)))))
                    (global.set $ptr (local.get $close))
                    (if (i32.and (i32.eqz (local.get $ended)) (i32.lt_u (local.get $close) (global.get $end)))
                      (then (call $markdownFenceCloser (local.get $quotes))))
                    ;; the closer consumed its line break: the next line starts
                    ;; outside the block quote until it shows its own `>`
                    (local.set $lineStart (i32.const 1))
                    (local.set $quotes (i32.const 0))
                    (local.set $hasList (i32.const 0))
                    (local.set $indentBase (global.get $ptr))
                    (br $next)))))

            ;; Unordered and ordered list markers.
            (local.set $p (call $markdownListMarkerEnd (global.get $ptr)))
            (if
              (i32.and
                (i32.gt_u (local.get $p) (global.get $ptr))
                (i32.and
                  (i32.lt_u (local.get $p) (global.get $end))
                  (call $lexIsSpace (i32.load8_u (local.get $p)))))
              (then
                (local.set $hasList (i32.const 1))
                (global.set $ptr (local.get $p))
                (call $emitTok
                  (enum.get $Token.punctuation.list_marker)
                  (local.get $lhs)
                  (global.get $ptr))
                ;; the item content keeps line-start meaning: `- ```js` opens
                ;; a fence and `- # title` is a heading
                (br $next)))
            (local.set $lineStart (i32.const 0))))

        ;; Pipe-table punctuation. A lightweight lexer also accepts a lone pipe
        ;; as markup rather than buffering table state.
        (if (i32.eq (local.get $c) (i32.const "|"))
          (then
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok (enum.get $Token.punctuation.markup) (local.get $lhs) (global.get $ptr))
            (br $next)))

        ;; `<`, a backtick, `[`, `*`, `_`, `~`, or `\`: the checks above took line
        ;; breaks and `|`. These constructs stop at the line end; find it once.
        (if (byteset.get "\0a\0d*<[\5c_`|~" (local.get $c))
          (then
            (if (i32.ge_u (global.get $ptr) (local.get $lineCache))
              (then (local.set $lineCache (call $markdownLineEnd (global.get $ptr)))))

            ;; Autolinks, else inline HTML: give exactly one bounded construct
            ;; to the HTML lexer.
            (if (i32.eq (local.get $c) (i32.const "<"))
              (then
                (local.set $q (call $markdownAutolinkEnd (global.get $ptr) (local.get $lineCache)))
                (if (local.get $q)
                  (then
                    (local.set $p (i32.sub (local.get $q) (i32.const 1)))
                    (call $emitTok
                      (enum.get $Token.punctuation.bracket)
                      (global.get $ptr)
                      (i32.add (global.get $ptr) (i32.const 1)))
                    (call $emitTok
                      (enum.get $Token.link_uri)
                      (i32.add (global.get $ptr) (i32.const 1))
                      (local.get $p))
                    (call $emitTok (enum.get $Token.punctuation.bracket) (local.get $p) (local.get $q))
                    (global.set $ptr (local.get $q))
                    (br $next)))
                (if (i32.ge_u (global.get $ptr) (local.get $htmlNoClose))
                  (then
                    (local.set $htmlEnd
                      (call $markdownHtmlEnd (global.get $ptr) (local.get $lineCache)))
                    (if (i32.eqz (local.get $htmlEnd))
                      (then (local.set $htmlNoClose (local.get $lineCache))))
                    (if (i32.gt_u (local.get $htmlEnd) (i32.add (global.get $ptr) (i32.const 1)))
                      (then
                        (call $markdownHtmlRange (global.get $ptr) (local.get $htmlEnd))
                        ;; the HTML lexer checkpoints an open script/style body
                        ;; at its range end; that is only the chunk end when the
                        ;; range reaches $eof, otherwise markdown continues here
                        (if
                          (i32.and
                            (global.get $streaming)
                            (i32.ne (local.get $htmlEnd) (global.get $eof)))
                          (then (call $markdownClearEmbeddedStream)))
                        (br $next)))))))

            ;; Inline code run. A run without a closer on the line is literal text.
            (if (i32.eq (local.get $c) (i32.const "`"))
              (then
                (local.set $q (call $markdownCodeSpanEnd (global.get $ptr) (local.get $lineCache)))
                (if (local.get $q)
                  (then
                    (global.set $ptr (local.get $q))
                    (call $emitTok (enum.get $Token.text.literal) (local.get $lhs) (global.get $ptr)))
                  (else
                    (global.set $ptr (call $markdownRunEnd (global.get $ptr) (local.get $lineCache)))
                    (call $emitTok (enum.get $Token.none) (local.get $lhs) (global.get $ptr))))
                ;; WARNING: extend the cached miss only across the same code span the closer scan skipped.
                (if (i32.eq (local.get $lhs) (global.get $markdownNoCloseTick))
                  (then
                    (global.set $markdownNoCloseTick
                      (call $scanFindSpecial (global.get $ptr) (local.get $lineCache) (i32.const "`") (i32.const 0) (i32.const 0)))))
                (br $next)))

            ;; `[label](uri)` links. A `[` whose `]` scan would start at or
            ;; before a memoised failure finds the same `]` again, or none: skip
            ;; it.
            (if (i32.eq (local.get $c) (i32.const "["))
              (then
                (if (i32.gt_u (i32.add (global.get $ptr) (i32.const 1)) (local.get $linkNoClose))
                  (then
                    (if (i32.ge_u (global.get $ptr) (local.get $linkClose))
                      (then
                        (local.set $linkClose
                          (call $scanFindSpecial
                            (i32.add (global.get $ptr) (i32.const 1))
                            (local.get $lineCache)
                            (i32.const "]")
                            (i32.const 0)
                            (i32.const 0)))))
                    (local.set $p (local.get $linkClose))
                    (local.set $q (call $markdownImageLink (global.get $ptr) (local.get $lineCache) (local.get $p)))
                    (if (local.get $q)
                      (then
                        (global.set $ptr (local.get $q))
                        (br $next)))
                    (local.set $q (i32.add (global.get $ptr) (i32.const 1)))
                    (block $labelDone
                      (loop $label
                        (local.set $q
                          (call $scanFindSpecial (local.get $q) (local.get $p) (i32.const "[") (i32.const 1) (i32.const 0)))
                        (br_if $labelDone (i32.ge_u (local.get $q) (local.get $p)))
                        (br_if $labelDone (i32.eq (i32.load8_u (local.get $q)) (i32.const "[")))
                        (local.set $q (i32.add (local.get $q) (i32.const 2)))
                        (br $label)))
                    (if (i32.lt_u (local.get $q) (local.get $p))
                      (then
                        (global.set $ptr (local.get $q))
                        (call $emitTok (enum.get $Token.none) (local.get $lhs) (global.get $ptr))
                        (br $next)))
                    (if
                      (i32.and
                        (i32.lt_u (i32.add (local.get $p) (i32.const 1)) (local.get $lineCache))
                        (i32.and
                          (i32.eq (i32.load8_u (local.get $p)) (i32.const "]"))
                          (i32.eq (i32.load8_u offset=1 (local.get $p)) (i32.const "("))))
                      (then
                        ;; a `(` before the `)` nests: destinations take balanced parentheses
                        (local.set $q
                          (call $scanFind3
                            (i32.add (local.get $p) (i32.const 2))
                            (i32.const "(")
                            (i32.const ")")
                            (i32.const 10)))
                        (if (i32.ge_u (local.get $q) (local.get $lineCache))
                          (then (local.set $q (local.get $lineCache))))
                        (if
                          (i32.and
                            (i32.lt_u (local.get $q) (local.get $lineCache))
                            (i32.eq (i32.load8_u (local.get $q)) (i32.const "(")))
                          (then
                            (local.set $count (i32.const 0))
                            (block $parenDone
                              (loop $paren
                                (br_if $parenDone (i32.ge_u (local.get $q) (local.get $lineCache)))
                                (br_if $parenDone
                                  (i32.and
                                    (i32.ne (local.get $count) (i32.const 0))
                                    (i32.le_u (i32.load8_u (local.get $q)) (i32.const 32))))
                                (if (i32.eq (i32.load8_u (local.get $q)) (i32.const "("))
                                  (then (local.set $count (i32.add (local.get $count) (i32.const 1)))))
                                (if (i32.eq (i32.load8_u (local.get $q)) (i32.const ")"))
                                  (then
                                    (br_if $parenDone (i32.eqz (local.get $count)))
                                    (local.set $count (i32.sub (local.get $count) (i32.const 1)))))
                                (local.set $q (i32.add (local.get $q) (i32.const 1)))
                                (br $paren)))))
                        (if
                          (i32.and
                            (i32.lt_u (local.get $q) (local.get $lineCache))
                            (i32.eq (i32.load8_u (local.get $q)) (i32.const ")")))
                          (then
                            (call $markdownLink (global.get $ptr) (local.get $p) (local.get $q))
                            (global.set $ptr (i32.add (local.get $q) (i32.const 1)))
                            (br $next)))
                        ;; a blank inside an unbalanced `(` ends the destination at $q; a
                        ;; later `[` before $q is not retried, which keeps the line linear
                        (local.set $linkNoClose (local.get $q)))
                      (else
                        ;; `]` missing, or not followed by `(`: later `[` up to
                        ;; that `]` would find the same one
                        (local.set $linkNoClose
                          (select
                            (local.get $lineCache)
                            (local.get $p)
                            (i32.ge_u (local.get $p) (local.get $lineCache))))))))))

            ;; Delimiters share the style of the enclosed Markdown text.
            (if (byteset.get "*_~" (local.get $c))
              (then
                (local.set $p (call $markdownRunEnd (local.get $lhs) (local.get $lineCache)))
                (local.set $count (i32.sub (local.get $p) (local.get $lhs)))
                ;; `~` pairs one or two tildes of equal width. A `*`/`_` run
                ;; tries widths 3, 2, 1 so one part of a mixed run such as
                ;; `***a** b*` still pairs.
                (local.set $count
                  (if (result i32) (i32.eq (local.get $c) (i32.const "~"))
                    (then (select (local.get $count) (i32.const 0) (i32.le_u (local.get $count) (i32.const 2))))
                    (else (select (i32.const 3) (local.get $count) (i32.gt_u (local.get $count) (i32.const 3))))))
                (block $plain
                  (loop $width
                    (br_if $plain (i32.eqz (local.get $count)))
                    (local.set $close (call $markdownEmphasisEnd
                      (local.get $lhs) (local.get $c) (local.get $count) (local.get $p) (local.get $lineCache)))
                    (if (i32.eqz (local.get $close))
                      (then
                        (local.set $count
                          (select (i32.sub (local.get $count) (i32.const 1)) (i32.const 0)
                            (i32.ne (local.get $c) (i32.const "~"))))
                        (br $width)))
                    (call $emitTok
                      (select (enum.get $Token.markup.strikethrough)
                        (select (enum.get $Token.emphasis.strong.italic)
                          (select (enum.get $Token.emphasis.strong) (enum.get $Token.emphasis)
                            (i32.eq (local.get $count) (i32.const 2)))
                          (i32.eq (local.get $count) (i32.const 3)))
                        (i32.eq (local.get $c) (i32.const "~")))
                      (local.get $lhs) (local.get $close))
                    (global.set $ptr (local.get $close))
                    (br $next)))
                (global.set $ptr (local.get $p))
                (call $emitTok (enum.get $Token.none) (local.get $lhs) (global.get $ptr))
                (br $next)))

            ;; Backslash escape: only ASCII punctuation can be escaped. Any
            ;; other byte stays outside the token, so `\` before a line break is
            ;; a hard break and the next line keeps its line-start meaning.
            (if (i32.eq (local.get $c) (i32.const 92))
              (then
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                (if
                  (i32.and
                    (i32.lt_u (global.get $ptr) (global.get $end))
                    (call $markdownIsPunct (i32.load8_u (global.get $ptr))))
                  (then
                    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                    (call $emitTok (enum.get $Token.string.escape) (local.get $lhs) (global.get $ptr)))
                  (else (call $emitTok (enum.get $Token.none) (local.get $lhs) (global.get $ptr))))
                (br $next)))))

        ;; Batch ordinary text up to the next potentially meaningful byte.
        (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
        (global.set $ptr (call $markdownPlainEnd (global.get $ptr)))
        (call $emitTok (enum.get $Token.none) (local.get $lhs) (global.get $ptr))
        (br $next))))
)
