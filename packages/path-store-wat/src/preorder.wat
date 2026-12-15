(module
  (import "./ingest.wat")

  ;; Compact preorder v1. ASCII depth (+32), kind, escaped basename, LF.
  ;; A directory introduces the parent id for the next depth. No full path
  ;; is reconstructed. Stack entries survive chunk boundaries until finish.
  (global $maxDepth (mut i32) (i32.const 0))
  (func (export "preorder") (param $p i32) (param $len i32) (result i32)
    (local $end i32) (local $depth i32) (local $kind i32) (local $flags i32)
    (local $pathLen i32) (local $start i32) (local $parent i32) (local $id i32) (local $count i32)
    (local.set $end (i32.add (local.get $p) (local.get $len)))
    (block $done
      (loop $record
        (br_if $done (i32.ge_u (local.get $p) (local.get $end)))
        (local.set $depth (i32.sub (i32.load8_u (local.get $p)) (i32.const 32)))
        (if (i32.or (i32.gt_u (local.get $depth) (global.get $maxDepth))
                    (i32.gt_u (local.get $depth) (i32.const 94)))
          (then (unreachable)))
        (local.set $kind (i32.load8_u offset=1 (local.get $p)))
        (local.set $flags (i32.const 0))
        (if (i32.ne (local.get $kind) (i32.const 46))
          (then
            (local.set $flags (i32.const $F.dir))
            (if (i32.eq (local.get $kind) (i32.const 43))
              (then (local.set $flags (i32.const $F.dir+1)))
              (else (if (i32.ne (local.get $kind) (i32.const 47)) (then (unreachable)))))))
        (local.set $p (i32.add (local.get $p) (i32.const 2)))
        (local.set $start (local.get $p))
        (block $name
          (loop $scan
            (if (i32.ge_u (local.get $p) (local.get $end)) (then (unreachable)))
            (br_if $name (i32.eq (i32.load8_u (local.get $p)) (i32.const 10)))
            (if (i32.eq (i32.load8_u (local.get $p)) (i32.const 47)) (then (unreachable)))
            (local.set $p (i32.add (local.get $p) (i32.const 1)))
            (br $scan)))
        (if (i32.eq (local.get $start) (local.get $p)) (then (unreachable)))
        (local.set $parent (i32.const 0))
        (if (local.get $depth)
          (then (local.set $parent (call $get (i32.const $A.stack) (local.get $depth)))))
        ;; The second stack region holds each ancestor's encoded prefix
        ;; length, including the slash. Both regions fit in the initial stack.
        (local.set $pathLen (i32.add (i32.sub (local.get $p) (local.get $start))
          (call $get (i32.const $A.stack) (i32.add (i32.const 128) (local.get $depth)))))
        (if (i32.ge_u (local.get $pathLen) (i32.const 16384)) (then (unreachable)))
        (call $set (i32.const $A.stack) (i32.add (i32.const 129) (local.get $depth))
          (i32.add (local.get $pathLen) (i32.const 1)))
        (global.set $maxDepth (local.get $depth))
        (local.set $depth (i32.add (local.get $depth) (i32.const 1)))
        (local.set $id (call $pushNode (local.get $parent)
          (call $internBytes (local.get $start) (i32.sub (local.get $p) (local.get $start)))
          (i32.or (i32.shl (local.get $depth) (i32.const $F.depthShift)) (local.get $flags))))
        (if (local.get $flags)
          (then
            (global.set $maxDepth (local.get $depth))
            (call $set (i32.const $A.stack) (local.get $depth) (local.get $id))))
        (call $set (i32.const $A.subtree) (local.get $parent)
          (i32.add (call $get (i32.const $A.subtree) (local.get $parent)) (i32.const 1)))
        (if (i32.ne (local.get $flags) (i32.const $F.dir))
          (then (local.set $count (i32.add (local.get $count) (i32.const 1)))))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $record)))
    (local.get $count))
)
