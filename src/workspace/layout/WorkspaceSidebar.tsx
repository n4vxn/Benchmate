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

/** Shared look for icon-only sidebar items with a clean left indicator bar. */
const MENU_BUTTON_CLASS = cn(
  'relative mx-auto flex size-10! items-center justify-center rounded-lg p-0! text-[var(--text-tertiary)] transition-colors',
  'hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
  'data-active:bg-transparent data-active:text-[#222522]',
  'data-active:before:absolute data-active:before:left-0 data-active:before:top-2 data-active:before:bottom-2 data-active:before:w-[3px] data-active:before:rounded-r-full data-active:before:bg-[#3d8b63]',
  'focus-visible:ring-2 focus-visible:ring-[var(--accent)]',
  '[&_svg]:size-[20px] [&_svg]:shrink-0',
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

      <SidebarContent className="gap-0 px-1 pt-3 group-data-[collapsible=icon]:px-0">
        <SidebarGroup className="gap-1 p-2 pb-1 group-data-[collapsible=icon]:p-0 group-data-[collapsible=icon]:py-1">
          <SidebarGroupContent>
            <SidebarMenu className="gap-1 group-data-[collapsible=icon]:items-center">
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
                      <Icon weight={isActive ? 'fill' : 'regular'} aria-hidden="true" />
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="gap-2 px-4 pt-2 pb-3 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:px-0">
        <SidebarMenu className="gap-1 group-data-[collapsible=icon]:items-center">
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
              <Gear weight={active === 'settings' ? 'fill' : 'regular'} aria-hidden="true" />
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
