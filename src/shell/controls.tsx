import { Check as CheckIcon } from "lucide-react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";

/** Escolha entre poucas opções lado a lado (Segmented Control do UI SDK: setas trocam, o realce desliza). */
export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <SegmentedControl className="seg" aria-label={label} value={value} onValueChange={(v) => { if (v != null) onChange(v as T); }}>
      <SegmentedControlIndicator className="seg-ind" />
      {options.map(([v, t]) => <SegmentedControlItem key={v} value={v}>{t}</SegmentedControlItem>)}
    </SegmentedControl>
  );
}

/** Caixa de marcar da casa (Checkbox do UI SDK). O clique não sobe: numa linha clicável, marcar não conta como clicar na linha. */
export function Check({ checked, onChange, label }: { checked: boolean; onChange: (on: boolean) => void; label?: string }) {
  return (
    <Checkbox className="chk" aria-label={label} checked={checked} onCheckedChange={(c) => onChange(c === true)} onClick={(e) => e.stopPropagation()}>
      <CheckboxIndicator className="chk-ind"><CheckIcon size={12} strokeWidth={2.5} aria-hidden /></CheckboxIndicator>
    </Checkbox>
  );
}
