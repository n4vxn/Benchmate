import {
  BookOpenText,
  ChatCircleDots,
  Gear,
  Graph,
  HardDrive,
  House,
  Waveform,
} from '@phosphor-icons/react';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarTrigger,
} from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';

export type WorkspaceSection = 'library' | 'graph' | 'chat' | 'review' | 'settings' | 'session';

export interface RecentSessionEntry {
  id: string;
  title: string;
}

export interface WorkspaceSidebarProps {
  active: WorkspaceSection;
  activeSessionId: string | null;
  recentSessions: readonly RecentSessionEntry[];
  onNavigate: (hash: string) => void;
}

interface NavItem {
  key: 'library' | 'graph' | 'chat' | 'review';
  label: string;
  hash: string;
  Icon: PhosphorIcon;
}

const NAV_ITEMS: readonly NavItem[] = [
  { key: 'library', label: 'Home', hash: '#/library', Icon: House },
  { key: 'graph', label: 'Graph', hash: '#/graph', Icon: Graph },
  { key: 'chat', label: 'Chat', hash: '#/chat', Icon: ChatCircleDots },
  { key: 'review', label: 'Review', hash: '#/review', Icon: BookOpenText },
];

/** Shared look for sidebar pill rows (expanded) and rounded tiles (collapsed). */
const MENU_BUTTON_CLASS = cn(
  'h-9 gap-2.5 rounded-full px-3 text-[13.5px] font-medium text-[var(--text-secondary)]',
  'hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
  'data-active:bg-[var(--surface-active)] data-active:font-medium data-active:text-[var(--text-primary)]',
  'focus-visible:ring-2 focus-visible:ring-[var(--accent)]',
  '[&_svg]:size-[18px] [&_svg]:shrink-0',
  '[&>span:last-child]:truncate',
  'group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:rounded-xl group-data-[collapsible=icon]:px-0',
);

const RECENT_BUTTON_CLASS = cn(
  'h-8 gap-2 rounded-full px-3 text-[13px] font-normal text-[var(--text-secondary)]',
  'hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
  'data-active:bg-[var(--surface-active)] data-active:font-medium data-active:text-[var(--text-primary)]',
  'focus-visible:ring-2 focus-visible:ring-[var(--accent)]',
  '[&>span:last-child]:truncate',
  'group-data-[collapsible=icon]:hidden',
);

/**
 * Single Granola-style sidebar: brand header, Workspace navigation, a Recent
 * sessions list and a compact footer (Settings + local workspace). Collapses
 * to an icon rail through the header trigger, the top bar trigger or Cmd/Ctrl+B
 * (state persisted by WorkspaceApp).
 */
export function WorkspaceSidebar({
  active,
  activeSessionId,
  recentSessions,
  onNavigate,
}: WorkspaceSidebarProps) {
  return (
    <Sidebar
      collapsible="icon"
      aria-label="Workspace navigation"
      className="[&_[data-slot=sidebar-inner]]:bg-[var(--surface-rail)]"
    >
      <SidebarHeader className="gap-2 px-3 pt-4 pb-1 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:px-0">
        <div className="flex items-center gap-2.5 px-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
          <span
            className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-card text-[var(--accent)] shadow-[var(--shadow-soft)] ring-1 ring-[var(--border-subtle)]"
            aria-hidden="true"
          >
            <Waveform className="size-[19px]" weight="bold" aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col leading-none group-data-[collapsible=icon]:hidden">
            <span className="truncate font-serif text-[21px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              Benchmate
            </span>
            <span className="mt-1.5 truncate text-[11.5px] text-[var(--text-secondary)]">
              Study workspace
            </span>
          </div>
          <SidebarTrigger
            className="-mr-1.5 size-8 shrink-0 rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] group-data-[collapsible=icon]:hidden"
            aria-label="Collapse sidebar"
            title="Collapse sidebar (⌘B)"
          />
        </div>
      </SidebarHeader>

      <SidebarContent className="gap-0 px-1 pt-3">
        <SidebarGroup className="gap-1 p-2 pb-1">
          <SidebarGroupLabel className="h-7 px-2.5 text-[11.5px] font-medium text-[var(--text-tertiary)] group-data-[collapsible=icon]:hidden">
            Workspace
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu className="gap-1">
              {NAV_ITEMS.map(({ key, label, hash, Icon }) => {
                const isActive = active === key;
                return (
                  <SidebarMenuItem key={key}>
                    <SidebarMenuButton
                      type="button"
                      isActive={isActive}
                      tooltip={label}
                      onClick={() => onNavigate(hash)}
                      aria-label={label}
                      aria-current={isActive ? 'page' : undefined}
                      className={MENU_BUTTON_CLASS}
                    >
                      <Icon weight="duotone" aria-hidden="true" />
                      <span>{label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup className="gap-1 p-2 pt-2">
          <SidebarGroupLabel className="flex h-7 items-center justify-between gap-2 px-2.5 text-[11.5px] font-medium text-[var(--text-tertiary)] group-data-[collapsible=icon]:hidden">
            <span>Recent</span>
            {recentSessions.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => onNavigate('#/library')}
                className="h-5 rounded-full px-1.5 text-[11px] font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
              >
                All sessions
              </Button>
            ) : null}
          </SidebarGroupLabel>
          <SidebarGroupContent>
            {recentSessions.length === 0 ? (
              <p className="px-3 pb-1 text-[12px] leading-relaxed text-[var(--text-tertiary)] group-data-[collapsible=icon]:hidden">
                No sessions yet
              </p>
            ) : (
              <SidebarMenu className="gap-0.5 group-data-[collapsible=icon]:hidden">
                {recentSessions.map((session) => {
                  const isActive = activeSessionId === session.id && active === 'session';
                  return (
                    <SidebarMenuItem key={session.id}>
                      <SidebarMenuButton
                        type="button"
                        size="sm"
                        isActive={isActive}
                        tooltip={session.title}
                        onClick={() => onNavigate(`#/session/${encodeURIComponent(session.id)}`)}
                        aria-label={session.title}
                        aria-current={isActive ? 'page' : undefined}
                        data-session-id={session.id}
                        className={RECENT_BUTTON_CLASS}
                      >
                        <span>{session.title}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            )}
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="gap-2 px-4 pt-2 pb-3 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:px-0">
        <SidebarMenu className="gap-1">
          <SidebarMenuItem>
            <SidebarMenuButton
              type="button"
              isActive={active === 'settings'}
              tooltip="Settings"
              onClick={() => onNavigate('#/settings')}
              aria-label="Settings"
              aria-current={active === 'settings' ? 'page' : undefined}
              className={MENU_BUTTON_CLASS}
            >
              <Gear weight="duotone" aria-hidden="true" />
              <span>Settings</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>

        <div className="flex items-center gap-2.5 rounded-2xl bg-card/60 px-2.5 py-2 ring-1 ring-[var(--border-subtle)] group-data-[collapsible=icon]:hidden">
          <span
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--tile-sage)] text-[var(--tile-icon)]"
            aria-hidden="true"
          >
            <HardDrive className="size-[17px]" weight="duotone" aria-hidden="true" />
          </span>
          <div className="grid min-w-0 flex-1 leading-tight">
            <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
              Local workspace
            </span>
            <span className="truncate text-[11px] text-[var(--text-secondary)]">
              On-device storage
            </span>
          </div>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}
