(module
  (import "../embed.wat")
  (import "../emitter.wat")
  (import "@pierre/wat-tools/lexer-state.wat")
  (import "./markdown.wat")
  (import "./tsx.wat")

  (func $mdxMarkdownRange (param $from i32) (param $to i32)
    (local $save i32)
    (if (i32.ge_u (local.get $from) (local.get $to))
      (then (return)))
    (local.set $save (global.get $end))
    (global.set $end (local.get $to))
    (global.set $ptr (local.get $from))
    (call $hlMarkdown)
    (global.set $end (local.get $save))
    (global.set $ptr (local.get $to)))

  (func $mdxTsxRange (param $from i32) (param $to i32)
    (local $c i32)
    (local $lhs i32)
    (local $save i32)
    (local $p i32)
    (local $dotted i32)
    ;; A close tag is a complete MDX token even when this bounded range starts
    ;; at `</`; open tags and expressions delegate to the TSX lexer below.
    (if
      (i32.and
        (i32.le_u (i32.add (local.get $from) (i32.const 2)) (local.get $to))
        (i32.and
          (i32.eq (i32.load8_u (local.get $from)) (i32.const "<"))
          (i32.eq (i32.load8_u offset=1 (local.get $from)) (i32.const "/"))))
      (then
        (call $emitTok
          (enum.get $Token.punctuation.bracket.jsx)
          (local.get $from)
          (i32.add (local.get $from) (i32.const 2)))
        (local.set $p (i32.add (local.get $from) (i32.const 2)))
        (global.set $ptr (local.get $p))
        (block $nameDone
          (loop $name
            (br_if $nameDone (i32.ge_u (global.get $ptr) (local.get $to)))
            (local.set $c (i32.load8_u (global.get $ptr)))
            (br_if $nameDone
              (i32.eqz
                (i32.or
                  (call $lexIsIdentContinue (local.get $c))
                  (i32.or
                    (i32.eq (local.get $c) (i32.const "."))
                    (i32.or
                      (i32.eq (local.get $c) (i32.const ":"))
                      (i32.eq (local.get $c) (i32.const "-")))))))
            (if (i32.eq (local.get $c) (i32.const "."))
              (then (local.set $dotted (i32.const 1))))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (br $name)))
        (call $emitTok
          (select
            (enum.get $Token.tag.component.jsx)
            (enum.get $Token.tag.jsx)
            (i32.or
              (local.get $dotted)
              (i32.and
                (i32.lt_u (local.get $p) (global.get $ptr))
                (i32.le_u (i32.sub (i32.load8_u (local.get $p)) (i32.const "A")) (i32.const 25)))))
          (local.get $p)
          (global.get $ptr))
        (block $tagDone
          (loop $tag
            (br_if $tagDone (i32.ge_u (global.get $ptr) (local.get $to)))
            (local.set $lhs (global.get $ptr))
            (local.set $c (i32.load8_u (global.get $ptr)))
            (if (call $lexIsSpace (local.get $c))
              (then
                (block $spaceDone
                  (loop $space
                    (br_if $spaceDone (i32.ge_u (global.get $ptr) (local.get $to)))
                    (br_if $spaceDone (i32.eqz (call $lexIsSpace (i32.load8_u (global.get $ptr)))))
                    (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
                    (br $space)))
                (call $emitGap (local.get $lhs) (global.get $ptr))
                (br $tag)))
            (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))
            (call $emitTok
              (select
                (enum.get $Token.punctuation.bracket.jsx)
                (enum.get $Token.none)
                (i32.eq (local.get $c) (i32.const ">")))
              (local.get $lhs)
              (global.get $ptr))
            (br $tag)))
        (global.set $ptr (local.get $to))
        (return)))
    (local.set $save (global.get $end))
    (global.set $end (local.get $to))
    (global.set $ptr (local.get $from))
    (call $hlTsx)
    (global.set $end (local.get $save))
    (global.set $ptr (local.get $to)))

  ;; a copy keeps the markdown lexer's code-span scan inlined there
  (func-variant $mdxCodeSpanEnd $markdownCodeSpanEnd)

  ;; Start of the line after the one at $p, or $end. A shared call keeps
  ;; the CR/LF step out of each line walk below.
  (func $mdxNextLine (param $p i32) (result i32)
    (call $markdownAfterLine (call $markdownLineEnd (local.get $p))))

  ;; The end of a `/* */` or `//` comment at the `/` at $p, or $p if no
  ;; comment starts there. Both MDX tag scans skip comments between
  ;; attributes, as the TSX tag steps do. An unclosed comment runs to $end.
  (func $mdxCommentEnd (param $p i32) (result i32)
    (local $c i32)
    (local $save i32)
    (if (i32.ge_u (i32.add (local.get $p) (i32.const 1)) (global.get $end))
      (then (return (local.get $p))))
    (local.set $c (i32.load8_u offset=1 (local.get $p)))
    (if (i32.and (i32.ne (local.get $c) (i32.const "*")) (i32.ne (local.get $c) (i32.const "/")))
      (then (return (local.get $p))))
    (local.set $save (global.get $ptr))
    (global.set $ptr (i32.add (local.get $p) (i32.const 2)))
    (if (i32.eq (local.get $c) (i32.const "*"))
      (then (call $scanBlockCommentEnd))
      (else (call $scanToLineEnd)))
    (local.set $p (global.get $ptr))
    (global.set $ptr (local.get $save))
    (local.get $p))

  ;; One JSX open/close tag, including quoted and braced attribute values.
  (func $mdxJsxEnd (param $lhs i32) (result i32)
    (local $c i32)
    (local $p i32)
    (local $to i32)
    (local $close i32)
    (local $value i32) ;; 0 tag/name, 1 after `=`, 2 unquoted value
    (local.set $p (i32.add (local.get $lhs) (i32.const 1)))
    (if (i32.ge_u (local.get $p) (global.get $end))
      (then (return (i32.add (local.get $lhs) (i32.const 1)))))
    (local.set $c (i32.load8_u (local.get $p)))
    (if (i32.eq (local.get $c) (i32.const "/"))
      (then
        (local.set $close (i32.const 1))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (if (i32.ge_u (local.get $p) (global.get $end))
          (then (return (i32.add (local.get $lhs) (i32.const 1)))))
        (local.set $c (i32.load8_u (local.get $p)))))
    (if
      (i32.eqz
        (i32.or (call $lexIsIdentStart (local.get $c)) (i32.eq (local.get $c) (i32.const ">"))))
      (then (return (i32.add (local.get $lhs) (i32.const 1)))))
    ;; a close tag has no attribute values: it ends at the first `>`; a `<`
    ;; before that starts another tag, so this one never closed
    (if (local.get $close)
      (then
        (local.set $p (call $lexFindEither (local.get $p) (i32.const ">") (i32.const "<")))
        (if
          (i32.and
            (i32.lt_u (local.get $p) (global.get $end))
            (i32.eq (i32.load8_u (local.get $p)) (i32.const ">")))
          (then (return (i32.add (local.get $p) (i32.const 1)))))
        (return (i32.add (local.get $lhs) (i32.const 1)))))
    (block $done
      (loop $l
        (br_if $done (i32.ge_u (local.get $p) (global.get $end)))
        (local.set $c (i32.load8_u (local.get $p)))
        (if (i32.eq (local.get $c) (i32.const ">"))
          (then (return (i32.add (local.get $p) (i32.const 1)))))
        ;; a stray `<` outside quotes and braces: the tag never closed, and
        ;; a line-fed lexer could not have joined it with the next line either
        (br_if $done (i32.eq (local.get $c) (i32.const "<")))
        (if
          (i32.and
            (i32.eq (local.get $value) (i32.const 1))
            (i32.eqz (call $lexIsSpace (local.get $c))))
          (then
            (if
              (i32.or (i32.eq (local.get $c) (i32.const 34)) (i32.eq (local.get $c) (i32.const 39)))
              (then
                ;; SIMD-find the closing quote; unterminated stops at $end
                (local.set $p
                  (call $lexFindByte (i32.add (local.get $p) (i32.const 1)) (local.get $c)))
                (if (i32.lt_u (local.get $p) (global.get $end))
                  (then (local.set $p (i32.add (local.get $p) (i32.const 1)))))
                (local.set $value (i32.const 0))
                (br $l)))
            ;; a `{` value is an expression, as one between attributes
            (if (i32.ne (local.get $c) (i32.const "{"))
              (then (local.set $value (i32.const 2))))))
        (if (i32.and (i32.le_u (local.get $value) (i32.const 1)) (i32.eq (local.get $c) (i32.const "{")))
          (then
            (local.set $p (call $tsxExpressionEnd (local.get $p) (local.get $p)))
            (local.set $value (i32.const 0))
            (br $l)))
        (if (i32.and (i32.eqz (local.get $value)) (i32.eq (local.get $c) (i32.const "/")))
          (then
            (local.set $to (call $mdxCommentEnd (local.get $p)))
            (if (i32.ne (local.get $to) (local.get $p))
              (then
                (local.set $p (local.get $to))
                (br $l)))))
        (if (i32.and (i32.eq (local.get $value) (i32.const 2)) (call $lexIsSpace (local.get $c)))
          (then (local.set $value (i32.const 0))))
        (if (i32.and (i32.eqz (local.get $value)) (i32.eq (local.get $c) (i32.const "=")))
          (then (local.set $value (i32.const 1))))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $l)))
    (i32.add (local.get $lhs) (i32.const 1)))

  ;; Find the end of the fence opened by the line at $p, or return 0.
  ;; Markdown handles the body according to its info string. Braces and
  ;; angle brackets there do not start MDX expressions or JSX.
  ;; Use Markdown's container rules and closer scan to keep both lexers'
  ;; fence bounds consistent.
  (func $mdxFenceEnd (param $p i32) (result i32)
    (local $close i32)
    (local $fence i32)
    (local $len i32)
    (local $q i32)
    (local $quotes i32)
    (local $hasList i32)
    (local $indentBase i32)
    (local $indent i32)
    (local.set $indentBase (local.get $p))
    ;; line prefix, as the markdown lexer keeps line-start meaning behind it:
    ;; spaces, `>` markers (counted), and list markers followed by a blank
    (block $prefixDone
      (loop $prefix
        (br_if $prefixDone (i32.ge_u (local.get $p) (global.get $end)))
        (local.set $fence (i32.load8_u (local.get $p)))
        (local.set $q (local.get $p))
        (if (i32.eq (local.get $fence) (i32.const ">"))
          (then
            (local.set $quotes (i32.add (local.get $quotes) (i32.const 1)))
            (local.set $q (i32.add (local.get $q) (i32.const 1)))
            (local.set $hasList (i32.const 0))
            (local.set $indentBase
              (i32.add (local.get $q)
                (i32.and
                  (i32.lt_u (local.get $q) (global.get $end))
                  (i32.eq (i32.load8_u (local.get $q)) (i32.const 32))))))
          (else
            (if (i32.eq (local.get $fence) (i32.const 32))
              (then (local.set $q (i32.add (local.get $q) (i32.const 1))))
              (else
                (local.set $q (call $markdownListMarkerEnd (local.get $p)))
                ;; a list marker counts only with a blank after it
                (br_if $prefixDone (i32.eq (local.get $q) (local.get $p)))
                (br_if $prefixDone
                  (i32.or
                    (i32.ge_u (local.get $q) (global.get $end))
                    (i32.eqz (call $lexIsSpace (i32.load8_u (local.get $q))))))
                (local.set $hasList (i32.const 1))))))
        (local.set $p (local.get $q))
        (br $prefix)))
    (if (i32.ge_u (local.get $p) (global.get $end))
      (then (return (i32.const 0))))
    (if
      (i32.and
        (i32.ne (local.get $fence) (i32.const "`"))
        (i32.ne (local.get $fence) (i32.const "~")))
      (then (return (i32.const 0))))
    (local.set $q (local.get $p))
    (block $openDone
      (loop $openRun
        (br_if $openDone (i32.ge_u (local.get $q) (global.get $end)))
        (br_if $openDone (i32.ne (i32.load8_u (local.get $q)) (local.get $fence)))
        (local.set $q (i32.add (local.get $q) (i32.const 1)))
        (br $openRun)))
    (local.set $len (i32.sub (local.get $q) (local.get $p)))
    (local.set $indent
      (call $markdownEncodeFenceIndent
        (i32.sub (local.get $p) (local.get $indentBase))
        (local.get $hasList)))
    (if (i32.lt_u (local.get $len) (i32.const 3))
      (then (return (i32.const 0))))
    (if (i32.eq (local.get $fence) (i32.const "`"))
      (then
        (local.set $close (call $markdownLineEnd (local.get $q)))
        (if
          (i32.lt_u
            (call $scanFindSpecial
              (local.get $q)
              (local.get $close)
              (i32.const "`")
              (i32.const 0)
              (i32.const 0))
            (local.get $close))
          (then (return (i32.const 0))))))
    (local.set $close
      (call $markdownFenceClose
        (call $mdxNextLine (local.get $q))
        (local.get $fence)
        (local.get $len)
        (local.get $quotes)
        (local.get $indent)))
    (if (global.get $markdownFenceEnded)
      (then (return (local.get $close))))
    ;; unterminated: the block runs to the end, exactly as markdown treats it
    (if (i32.ge_u (local.get $close) (global.get $end))
      (then (return (global.get $end))))
    (call $mdxNextLine (local.get $close)))

  ;; When the line at $p opens an MDX ESM block - `import` or `export` at the
  ;; very line start, then a blank, `{`, or `*` - return 1. Otherwise return 0.
  (func $mdxEsmStart (param $p i32) (result i32)
    (local $c i32)
    (local $word i32)
    (if (i32.gt_u (i32.add (local.get $p) (i32.const 7)) (global.get $end))
      (then (return (i32.const 0))))
    (local.set $word (i32.load (local.get $p)))
    (if
      (i32.eqz
        (i32.or
          (i32.and
            (i32.eq (local.get $word) (i32.const "impo"))
            (i32.eq (i32.load16_u offset=4 (local.get $p)) (i32.const "rt")))
          (i32.and
            (i32.eq (local.get $word) (i32.const "expo"))
            (i32.eq (i32.load16_u offset=4 (local.get $p)) (i32.const "rt")))))
      (then (return (i32.const 0))))
    (local.set $c (i32.load8_u offset=6 (local.get $p)))
    (if
      (i32.eqz
        (i32.or
          (i32.or (i32.eq (local.get $c) (i32.const 32)) (i32.eq (local.get $c) (i32.const 9)))
          (i32.or (i32.eq (local.get $c) (i32.const "{")) (i32.eq (local.get $c) (i32.const "*")))))
      (then (return (i32.const 0))))
    (i32.const 1))

  ;; Lex ESM line by line until a blank line outside an open JS construct.
  ;; The TSX stream state owns strings, comments, regexes, and bracket depth;
  ;; a second byte scanner would disagree about brackets inside literals.
  (func $mdxEsmRange (param $from i32) (param $resume i32) (result i32)
    (local $lineEnd i32)
    (local $p i32)
    (local $saveEof i32)
    (local $saveStreaming i32)
    (local $saveEnd i32)
    (local.set $saveEof (global.get $eof))
    (local.set $saveStreaming (global.get $streaming))
    (local.set $saveEnd (global.get $end))
    (global.set $streaming (i32.const 1))
    (block $done
      (loop $lines
        (br_if $done (i32.ge_u (local.get $from) (global.get $end)))
        (local.set $lineEnd (call $markdownLineEnd (local.get $from)))
        (local.set $p (call $lexSkipSpaceAt (local.get $from)))
        (if (local.get $resume)
          (then
            (br_if $done
              (i32.and
                (i32.eq (local.get $p) (local.get $lineEnd))
                (i32.eqz
                  (i32.or
                    (i32.or (global.get $brkSp) (global.get $jsxSp))
                    (i32.or (global.get $tsxStreamMode) (global.get $jsTemplateLexSp))))))))
        (local.set $p (call $markdownAfterLine (local.get $lineEnd)))
        (global.set $eof (local.get $p))
        ;; A modular build has no `tsx` entry for $markdownCodeRange
        ;; to call, so it runs the TSX lexer here. Past the depth limit (see
        ;; $markdownCodeRange) the lines stay literal text.
        (if
          (i32.and
            (global.get $externalEmbedding)
            (i32.lt_u (i32.load8_u (i32.const 14)) (i32.const 8)))
          (then
            (global.set $ptr (local.get $from))
            (global.set $end (local.get $p))
            (call $hlTsxStream (i32.eqz (local.get $resume)))
            (global.set $end (local.get $saveEnd))
            (global.set $markdownBodyRan (i32.const 1)))
          (else
            (call $markdownCodeRange
              (enum.get $Language.tsx)
              (local.get $from)
              (local.get $p)
              (local.get $resume))))
        (local.set $resume (global.get $markdownBodyRan))
        (local.set $from (local.get $p))
        (br $lines)))
    (global.set $eof (local.get $saveEof))
    (global.set $streaming (local.get $saveStreaming))
    (if (i32.and (local.get $saveStreaming) (i32.eq (local.get $from) (global.get $end)))
      (then
        (call $markdownFenceSet
          (i32.const 1)
          (i32.const 0)
          (i32.or (enum.get $Language.tsx) (i32.shl (local.get $resume) (i32.const 15)))))
      (else (call $markdownClearEmbeddedStream)))
    (global.set $ptr (local.get $from))
    (local.get $from))

  ;; Resume the ESM block (pseudo fence byte 1) or JSX tag (byte 2) saved by
  ;; $hlMdx; a blank line ends both unless the TSX lexer closes the tag first.
  (func $mdxEsmResume (param $fence i32) (param $reg i32) (result i32)
    (local $p i32)
    (local $q i32)
    (if (i32.eq (local.get $fence) (i32.const 2))
      (then
        (local.set $p (global.get $ptr))
        (block $blank
          (loop $lines
            (br_if $blank (i32.ge_u (local.get $p) (global.get $end)))
            (local.set $q (call $lexSkipSpaceAt (local.get $p)))
            (br_if $blank (i32.eq (call $markdownLineEnd (local.get $q)) (local.get $q)))
            (local.set $p (call $mdxNextLine (local.get $p)))
            (br $lines)))
        (local.set $q (i32.const 1))
        (if (i32.lt_u (global.get $ptr) (local.get $p))
          (then (local.set $q (call $mdxJsxLines (local.get $p) (i32.const 0)))))
        (if (i32.eq (local.get $q) (i32.const 1))
          (then
            (if (i32.eq (local.get $p) (global.get $end))
              (then (return (i32.const 1))))
            (local.set $q (local.get $p))))
        (call $markdownClearEmbeddedStream)
        (global.set $ptr (local.get $q))
        (call $markdownFenceSet (i32.const 0) (i32.const 0) (i32.const 0))
        (return (i32.const 0))))
    (if
      (i32.eq
        (call $mdxEsmRange
          (global.get $ptr)
          (i32.ne (i32.and (local.get $reg) (i32.const 0x8000)) (i32.const 0)))
        (global.get $end))
      (then (return (i32.const 1))))
    (call $markdownFenceSet (i32.const 0) (i32.const 0) (i32.const 0))
    (i32.const 0))

  ;; Lex the JSX tag at $ptr up to $to line by line as stream region 5, as a
  ;; line-fed stream does. Return where TSX closed the tag, or 1 if still open.
  (func $mdxJsxLines (param $to i32) (param $first i32) (result i32)
    (local $line i32)
    (local $root i32)
    (local $save i32)
    (local $saveEof i32)
    (local $saveStreaming i32)
    (local.set $save (global.get $end))
    (local.set $saveEof (global.get $eof))
    (local.set $saveStreaming (global.get $streaming))
    (global.set $streaming (i32.const 1))
    (local.set $root (i32.const 1))
    (local.set $line (global.get $ptr))
    (block $done
      (loop $lines
        (br_if $done (i32.ge_u (local.get $line) (local.get $to)))
        (global.set $ptr (local.get $line))
        (global.set $end (local.get $save))
        (local.set $line (call $mdxNextLine (local.get $line)))
        (global.set $end (local.get $line))
        (global.set $eof (local.get $line))
        (if (local.get $first)
          (then
            (local.set $root (global.get $ptr))
            (global.set $ptr (local.get $line))
            (call $streamSetRegion (i32.const 5))
            (global.set $ptr (local.get $root))
            (global.set $jsxRootEnd (i32.const 1))
            (call $hlTsxStream (i32.const 1))
            (local.set $root (global.get $jsxRootEnd))
            (global.set $jsxRootEnd (i32.const 0))
            (global.set $streamRegionStarted (i32.const 1))
            (local.set $first (i32.const 0)))
          (else
            (if (i32.eqz (call $streamResumeLang (enum.get $Language.mdx)))
              (then (local.set $root (global.get $ptr))))))
        (br_if $lines (i32.eq (local.get $root) (i32.const 1)))))
    (global.set $streaming (local.get $saveStreaming))
    (global.set $eof (local.get $saveEof))
    (global.set $end (local.get $save))
    (local.get $root))

  ;; Check whether `<` at $p starts JSX that continues on the next line; $end
  ;; is the end of this line.
  ;; Bytes after the name must be attributes: names, `=`, quoted values,
  ;; expressions, comments, `/`, or blanks. Also require a component name,
  ;; line-start position, or attribute assignment. This prevents incomplete
  ;; prose such as `a <b c` from consuming later lines as attributes.
  (func $mdxTagStartContinues (param $p i32) (result i32)
    (local $c i32)
    (local $evidence i32)
    (local $q i32)
    (local $to i32)
    (local.set $c (i32.load8_u offset=1 (local.get $p)))
    (local.set $evidence (i32.le_u (i32.sub (local.get $c) (i32.const "A")) (i32.const 25)))
    ;; flow position: only blanks between the line start and the `<`
    (local.set $q (local.get $p))
    (block $lineChecked
      (loop $back
        (if (i32.le_u (local.get $q) (global.get $srcBase))
          (then
            (local.set $evidence (i32.const 1))
            (br $lineChecked)))
        (local.set $c (i32.load8_u (i32.sub (local.get $q) (i32.const 1))))
        (if (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13)))
          (then
            (local.set $evidence (i32.const 1))
            (br $lineChecked)))
        (br_if $lineChecked
          (i32.and (i32.ne (local.get $c) (i32.const 32)) (i32.ne (local.get $c) (i32.const 9))))
        (local.set $q (i32.sub (local.get $q) (i32.const 1)))
        (br $back)))
    (local.set $q (i32.add (local.get $p) (i32.const 1)))
    (block $done
      (loop $attrs
        (br_if $done (i32.ge_u (local.get $q) (global.get $end)))
        (local.set $c (i32.load8_u (local.get $q)))
        (if (i32.eq (local.get $c) (i32.const "="))
          (then (local.set $evidence (i32.const 1))))
        (if (i32.or (i32.eq (local.get $c) (i32.const 34)) (i32.eq (local.get $c) (i32.const 39)))
          (then
            (local.set $q (call $lexFindByte (i32.add (local.get $q) (i32.const 1)) (local.get $c)))
            (br_if $done (i32.ge_u (local.get $q) (global.get $end)))
            (local.set $q (i32.add (local.get $q) (i32.const 1)))
            (br $attrs)))
        (if (i32.eq (local.get $c) (i32.const "{"))
          (then
            (local.set $q (call $tsxExpressionEnd (local.get $q) (local.get $q)))
            (br $attrs)))
        (if (i32.eq (local.get $c) (i32.const "/"))
          (then
            (local.set $to (call $mdxCommentEnd (local.get $q)))
            (if (i32.ne (local.get $to) (local.get $q))
              (then
                (local.set $q (local.get $to))
                (br $attrs)))))
        (if
          (i32.eqz
            (i32.or
              (i32.or (call $lexIsSpace (local.get $c)) (call $lexIsIdentContinue (local.get $c)))
              (byteset.get "-./:=" (local.get $c))))
          (then (return (i32.const 0))))
        (local.set $q (i32.add (local.get $q) (i32.const 1)))
        (br $attrs)))
    (local.get $evidence))

  (func $hlMdx
    (local $fenceAt i32)
    (local $from i32)
    (local $inFence i32)
    (local $lineEnd i32)
    (local $lineCache i32)
    (local $lineStart i32)
    (local $tick i32)
    ;; no `>` before this position on its line: a `<` before it skips its scan
    (local $noClose i32)
    (local $open i32)
    (local $p i32)
    (local $save i32)
    (local $to i32)
    (call $lexEmitLeadingContinuation)
    ;; the memo describes the previous chunk's bytes once restored; the scan
    ;; below restarts from $ptr, so start every call without it
    (local.set $noClose (i32.const 0))
    (local.set $lineCache (i32.const 0))
    (local.set $lineStart (i32.const 0))
    (local.set $tick (i32.const 0))
    ;; Keep inherited Markdown YAML front matter opaque to MDX braces/angles.
    ;; Streaming also demands the first chunk, as the markdown lexer does.
    (local.set $p (call $frontMatterOpen))
    (if (local.get $p)
      (then
        (local.set $to (call $frontMatterClose (local.get $p)))
        (if (i32.lt_u (local.get $to) (global.get $end))
          (then (local.set $to (call $mdxNextLine (local.get $to)))))
        (call $mdxMarkdownRange (global.get $ptr) (local.get $to))))
    (local.set $from (global.get $ptr))
    (local.set $p (global.get $ptr))
    (local.set $fenceAt (global.get $ptr))
    ;; a stream region that closed mid-line leaves $ptr inside a line, where no
    ;; fence or ESM block starts
    (if
      (i32.and
        (i32.gt_u (global.get $ptr) (global.get $srcBase))
        (i32.and
          (i32.ne (i32.load8_u (i32.sub (global.get $ptr) (i32.const 1))) (i32.const 10))
          (i32.ne (i32.load8_u (i32.sub (global.get $ptr) (i32.const 1))) (i32.const 13))))
      (then (local.set $fenceAt (call $mdxNextLine (global.get $ptr)))))
    (block $done
      (loop $scan
        (local.set $p (call $lexFindEither (local.get $p) (i32.const "{") (i32.const "<")))
        ;; Walk whole lines up to the hit, or to the end when there is none,
        ;; skipping fenced blocks and lexing ESM blocks. `$fenceAt` only
        ;; moves forward, so each line is examined once across the scan, and
        ;; lines before $from, which a JSX tag or expression range already
        ;; covered, are not examined at all: the walk resumes at the first
        ;; line that starts at or after $from.
        (local.set $inFence (i32.const 0))
        (if (i32.lt_u (local.get $fenceAt) (local.get $from))
          (then
            (local.set $fenceAt
              (call $mdxNextLine (i32.sub (local.get $from) (i32.const 1))))))
        (block $fenceChecked
          (loop $fenceLines
            (br_if $fenceChecked (i32.gt_u (local.get $fenceAt) (local.get $p)))
            (br_if $fenceChecked (i32.ge_u (local.get $fenceAt) (global.get $end)))
            (local.set $to (call $mdxFenceEnd (local.get $fenceAt)))
            (if (local.get $to)
              (then
                (local.set $fenceAt (local.get $to))
                (if (i32.gt_u (local.get $to) (local.get $p))
                  (then
                    (local.set $inFence (i32.const 1))
                    (br $fenceChecked))))
              (else
                ;; An `import`/`export` line is JavaScript up to a blank
                ;; line. A hit past the block stays valid, so the next search
                ;; starts there: restarting at the block end would rescan to
                ;; $end after every block of a hit-free tail.
                (if (call $mdxEsmStart (local.get $fenceAt))
                  (then
                    (call $mdxMarkdownRange (local.get $from) (local.get $fenceAt))
                    (local.set $to (call $mdxEsmRange (local.get $fenceAt) (i32.const 0)))
                    (local.set $from (local.get $to))
                    (if (i32.lt_u (local.get $p) (local.get $to))
                      (then (local.set $p (local.get $to))))
                    (local.set $fenceAt (local.get $to))
                    (br $scan)))
                (local.set $lineStart (local.get $fenceAt))
                (local.set $fenceAt (call $mdxNextLine (local.get $fenceAt)))))
            (br $fenceLines)))
        (br_if $done (i32.ge_u (local.get $p) (global.get $end)))
        (if (local.get $inFence)
          (then
            (local.set $p (local.get $fenceAt))
            (br $scan)))
        ;; `{` and `<` in a code span are text. Pair the backticks before the hit
        ;; on its line from $from on, as the markdown range does; $tick is where
        ;; the pairing reached, so no byte is paired twice.
        (local.set $to
          (select (local.get $tick) (local.get $lineStart) (i32.gt_u (local.get $tick) (local.get $lineStart))))
        (if (i32.lt_u (local.get $to) (local.get $from))
          (then (local.set $to (local.get $from))))
        (block $paired
          (loop $ticks
            (local.set $to (call $scanFindSpecial (local.get $to) (local.get $p) (i32.const "`") (i32.const 0) (i32.const 0)))
            (br_if $paired (i32.ge_u (local.get $to) (local.get $p)))
            (local.set $save (local.get $to))
            (block $escDone
              (loop $esc
                (br_if $escDone (i32.le_u (local.get $save) (local.get $from)))
                (br_if $escDone (i32.ne (i32.load8_u (i32.sub (local.get $save) (i32.const 1))) (i32.const 92)))
                (local.set $save (i32.sub (local.get $save) (i32.const 1)))
                (br $esc)))
            (if (i32.and (i32.sub (local.get $to) (local.get $save)) (i32.const 1))
              (then
                (local.set $to (i32.add (local.get $to) (i32.const 1)))
                (br $ticks)))
            (if (i32.ge_u (local.get $p) (local.get $lineCache))
              (then (local.set $lineCache (call $markdownLineEnd (local.get $p)))))
            (local.set $save (call $mdxCodeSpanEnd (local.get $to) (local.get $lineCache)))
            (local.set $to
              (if (result i32) (local.get $save)
                (then (local.get $save))
                (else (call $markdownRunEnd (local.get $to) (local.get $lineCache)))))
            (br_if $ticks (i32.le_u (local.get $to) (local.get $p)))
            (local.set $tick (local.get $to))
            (local.set $p (local.get $to))
            (br $scan)))
        (local.set $tick (local.get $p))
        (if (i32.eq (i32.load8_u (local.get $p)) (i32.const "{"))
          (then
            ;; one pass, braces included: the TSX lexer stops at the outer
            ;; `}` itself, and an expression still open at a chunk end
            ;; streams as region 8
            (call $mdxMarkdownRange (local.get $from) (local.get $p))
            (global.set $ptr (local.get $p))
            (if (call $hlTsxExpression (i32.const 1) (i32.const 1) (i32.const 8) (i32.const 0))
              (then
                (call $emitTok
                  (enum.get $Token.punctuation.bracket)
                  (global.get $ptr)
                  (i32.add (global.get $ptr) (i32.const 1)))
                (global.set $ptr (i32.add (global.get $ptr) (i32.const 1)))))
            (local.set $from (global.get $ptr))
            (local.set $p (global.get $ptr))
            (br $scan)))
        (if (i32.eq (i32.load8_u (local.get $p)) (i32.const "<"))
          (then
            (if
              (i32.and
                (i32.le_u (i32.add (local.get $p) (i32.const 4)) (global.get $end))
                (i32.eq (i32.load (local.get $p)) (i32.const "<!--")))
              (then
                (if (i32.ge_u (local.get $p) (local.get $lineCache))
                  (then (local.set $lineCache (call $markdownLineEnd (local.get $p)))))
                (local.set $to (call $markdownHtmlEnd (local.get $p) (local.get $lineCache)))
                (local.set $lineEnd (call $markdownAfterLine (local.get $lineCache)))
                ;; markdown may not open this comment (a heading, emphasis): lex its
                ;; line alone, as a line-fed stream does; an HTML range to the line
                ;; end is an open comment, here or at a later `<!--`
                (if (i32.gt_u (local.get $to) (local.get $lineEnd))
                  (then
                    (global.set $markdownHtmlAt (i32.const 0))
                    (call $mdxMarkdownRange (local.get $from) (local.get $lineEnd))
                    (local.set $from (local.get $lineEnd))
                    (if (i32.eq (global.get $markdownHtmlAt) (local.get $lineEnd))
                      (then
                        (call $emitTok (enum.get $Token.comment) (local.get $lineEnd) (local.get $to))
                        (global.set $ptr (local.get $to))
                        (call $streamSetFixed32 (i32.const "-->") (i32.const 3) (enum.get $Token.comment))
                        (local.set $from (local.get $to))))
                    (local.set $p (local.get $from))
                    (br $scan)))
                (call $mdxMarkdownRange (local.get $from) (local.get $to))
                (local.set $from (local.get $to))
                (local.set $p (local.get $to))
                (br $scan)))
            ;; A tag closes on its own line, or runs from a line that shows it is a tag
            ;; to its TSX close or a blank line, the same as a line-fed stream.
            (local.set $save (global.get $end))
            (if (i32.ge_u (local.get $p) (local.get $lineCache))
              (then (local.set $lineCache (call $markdownLineEnd (local.get $p)))))
            (local.set $lineEnd (call $markdownAfterLine (local.get $lineCache)))
            (global.set $end (local.get $lineEnd))
            (local.set $to (i32.add (local.get $p) (i32.const 1)))
            (if (i32.ge_u (local.get $p) (local.get $noClose))
              (then
                (local.set $to (call $mdxJsxEnd (local.get $p)))
                (if
                  (i32.and
                    (i32.le_u (local.get $to) (i32.add (local.get $p) (i32.const 1)))
                    (i32.ge_u
                      (call $lexFindByte (i32.add (local.get $p) (i32.const 1)) (i32.const ">"))
                      (local.get $lineEnd)))
                  (then (local.set $noClose (local.get $lineEnd))))))
            (local.set $open
              (if (result i32)
                (i32.and
                  (i32.le_u (local.get $to) (i32.add (local.get $p) (i32.const 1)))
                  (i32.and
                    (i32.lt_u (i32.add (local.get $p) (i32.const 1)) (local.get $lineEnd))
                    (call $lexIsIdentStart (i32.load8_u offset=1 (local.get $p)))))
                (then (call $mdxTagStartContinues (local.get $p)))
                (else (i32.const 0))))
            (global.set $end (local.get $save))
            (if (i32.gt_u (local.get $to) (i32.add (local.get $p) (i32.const 1)))
              (then
                (call $mdxMarkdownRange (local.get $from) (local.get $p))
                (call $mdxTsxRange (local.get $p) (local.get $to))
                (local.set $from (local.get $to))
                (local.set $p (local.get $to))
                (br $scan)))
            (if (local.get $open)
              (then
                (local.set $to (local.get $lineEnd))
                (block $blank
                  (loop $lines
                    (br_if $blank (i32.ge_u (local.get $to) (global.get $end)))
                    (local.set $lineEnd (call $lexSkipSpaceAt (local.get $to)))
                    (br_if $blank (i32.eq (call $markdownLineEnd (local.get $lineEnd)) (local.get $lineEnd)))
                    (local.set $to (call $mdxNextLine (local.get $to)))
                    (br $lines)))
                (call $mdxMarkdownRange (local.get $from) (local.get $p))
                (global.set $ptr (local.get $p))
                (local.set $lineEnd (call $mdxJsxLines (local.get $to) (i32.const 1)))
                (if (i32.ne (local.get $lineEnd) (i32.const 1))
                  (then (local.set $to (local.get $lineEnd))))
                (if
                  (i32.and
                    (i32.eq (local.get $lineEnd) (i32.const 1))
                    (i32.and (global.get $streaming) (i32.eq (local.get $to) (global.get $eof))))
                  (then (call $markdownFenceSet (i32.const 2) (i32.const 0) (i32.const 0)))
                  (else (call $markdownClearEmbeddedStream)))
                (global.set $ptr (local.get $to))
                (local.set $from (local.get $to))
                (local.set $p (local.get $to))
                (br $scan)))))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $scan)))
    (call $mdxMarkdownRange (local.get $from) (global.get $end))
    (global.set $ptr (global.get $end)))
)
