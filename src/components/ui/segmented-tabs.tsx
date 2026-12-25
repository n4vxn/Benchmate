import * as React from "react"
import { cn } from "cn"
import { TabsList, TabsTrigger } from "./tabs"

/**
 * Ambient Notes preset on top of shadcn/ui Tabs:
 *   <Tabs value={...} onValueChange={...}>
 *     <SegmentedTabsList>
 *       <SegmentedTabsTrigger value="notes">…</SegmentedTabsTrigger>
 *     </SegmentedTabsList>
 *     <TabsContent value="notes">…</TabsContent>
 *   </Tabs>
 *
 * The full-width pill track + floating active pill mirrors the reference
 * layout while every primitive still comes from shadcn/ui (Radix Tabs).
 */
function SegmentedTabsList({
  className,
  ...props
}: React.ComponentProps<typeof TabsList>) {
  return (
    <TabsList
      className={cn(
        "inline-flex h-auto w-full items-center gap-1.5 rounded-none border-0 bg-transparent p-0 text-[var(--segmented-fg)]",
        className
      )}
      {...props}
    />
  )
}

function SegmentedTabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsTrigger>) {
  return (
    <TabsTrigger
      className={cn(
        "h-9 min-w-0 flex-1 gap-1.5 rounded-full border-0 bg-[var(--segmented-bg)] px-3 text-[13px] font-medium whitespace-nowrap text-[var(--segmented-fg)] shadow-none hover:bg-[var(--segmented-bg-hover)] hover:text-[var(--text-primary)] data-[state=active]:bg-[var(--segmented-active-bg)] data-[state=active]:text-[var(--segmented-active-fg)] data-[state=active]:shadow-none",
        className
      )}
      {...props}
    />
  )
}

export { SegmentedTabsList, SegmentedTabsTrigger }
