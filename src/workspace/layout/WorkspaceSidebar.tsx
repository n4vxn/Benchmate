import {
  BookOpenText,
  ChatCircleDots,
  Gear,
  Graph,
  House,
} from '@phosphor-icons/react';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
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

/**
 * Single Granola-style sidebar: brand header, Workspace navigation, a Recent
 * sessions list and a compact footer (Settings + local workspace). Collapses
 * to an icon rail through the header trigger, the top bar trigger or Cmd/Ctrl+B
 * (state persisted by WorkspaceApp).
 */
export function WorkspaceSidebar({
  active,
  onNavigate,
}: WorkspaceSidebarProps) {
  return (
    <Sidebar
      collapsible="icon"
      aria-label="Workspace navigation"
      className="[&_[data-slot=sidebar-inner]]:bg-[var(--surface-rail)]"
    >
      <SidebarHeader className="items-center px-0 pt-4 pb-1">
        <div className="flex items-center justify-center">
          <img
            src="/icons/icon128.png"
            alt="Benchmate"
            className="size-8 shrink-0 rounded-[7px]"
          />
        </div>
      </SidebarHeader>

      <SidebarContent className="gap-0 px-1 pt-3">
        <SidebarGroup className="gap-1 p-2 pb-1">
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
      </SidebarFooter>
    </Sidebar>
  );
}
