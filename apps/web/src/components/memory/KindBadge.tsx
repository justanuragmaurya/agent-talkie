import type { MemoryKind } from "@repo/shared";
import { cx } from "../ui";
import { KIND_STYLE } from "./kinds";

export function KindBadge({ kind }: { kind: MemoryKind }) {
  return <span className={cx("inline-flex h-5 items-center rounded-sm px-1.5 text-xs font-medium", KIND_STYLE[kind].badge)}>{KIND_STYLE[kind].label}</span>;
}
