import { useId, type ComponentProps, type ReactNode } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Option = { value: string; label: string; content?: ReactNode };

export function SelectField({ label, options, ...props }: ComponentProps<typeof Select> & {
  label: string;
  options: Option[];
}) {
  const id = useId();
  return <div className="select-field">
    <label htmlFor={id}>{label}</label>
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
