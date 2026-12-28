import type { ReactElement } from "react";
import { useSettings } from "@/lib/settings";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export function RailHint({ label, count, children }: {
  label: string; count?: number; children: ReactElement;
}) {
  const { settings } = useSettings();
  return <Tooltip>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    {settings.menuCollapsed && <TooltipContent side="right" sideOffset={10} className="break-all">
      {label}{count !== undefined && " · " + count}
    </TooltipContent>}
  </Tooltip>;
}
