import { useId, type ComponentProps, type ReactNode } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Option = { value: string; label: string; content?: ReactNode };

export function SelectField({ label, options, hideLabel, ...props }: ComponentProps<typeof Select> & {
  label: string;
  options: Option[];
  hideLabel?: boolean;
}) {
  const id = useId();
  return <div className={hideLabel ? "select-field area-filter" : "select-field"}>
    <label htmlFor={id} className={hideLabel ? "sr-only" : undefined}>{label}</label>
    <Select {...props}>
      <SelectTrigger id={id} className="w-full min-w-0 px-2.5">
        <SelectValue/>
      </SelectTrigger>
      <SelectContent position="popper" align="start" sideOffset={4}>
        {options.map(({ value, label, content }) =>
          <SelectItem key={value} value={value} textValue={label}>{content ?? label}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>;
}
