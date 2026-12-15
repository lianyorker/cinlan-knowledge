import type { ComponentProps } from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import "./utilities.css";

export const Tabs = TabsPrimitive.Root;
export const TabsContent = TabsPrimitive.Content;

export function TabsList({ className = "", ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List data-slot="tabs-list"
    className={`ck:inline-flex ck:items-center ck:rounded-lg ck:gap-0.5 ck:p-1 ${className}`} {...props} />;
}

export function TabsTrigger({ className = "", ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return <TabsPrimitive.Trigger data-slot="tabs-trigger"
    className={`ck:inline-flex ck:items-center ck:justify-center ck:gap-1.5 ck:rounded-md ck:px-3 ck:py-1.5 ck:transition-colors ck:data-[state=active]:shadow-sm ${className}`}
    {...props} />;
}
