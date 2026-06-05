// <SideNav> — left navigation rail.

export type SideNavView =
  | 'all-projects'
  | 'active-sprint'
  | 'backlog'
  | 'completed'
  | 'archived'
  | 'account-settings'
  | 'admin-users'
  | 'admin-tokens'
  | 'admin-audit';

interface NavItem { key: SideNavView; label: string; icon: string }

const NAV_ITEMS: readonly NavItem[] = [
  { key: 'all-projects', label: 'All Projects', icon: 'folder' },
  { key: 'active-sprint', label: 'Active Sprint', icon: 'bolt' },
  { key: 'backlog', label: 'Backlog', icon: 'list' },
  { key: 'completed', label: 'Completed', icon: 'check_circle' },
  { key: 'archived', label: 'Archived', icon: 'archive' },
  { key: 'account-settings', label: 'Account Settings', icon: 'manage_accounts' },
] as const;

/** Admin-only navigation items, visible when the user has admin permissions. */
const ADMIN_NAV_ITEMS: readonly NavItem[] = [
  { key: 'admin-users', label: 'User Management', icon: 'group' },
  { key: 'admin-tokens', label: 'MCP Tokens', icon: 'token' },
  { key: 'admin-audit', label: 'Audit Log', icon: 'policy' },
] as const;

export interface SideNavBoardItem { id: string; name: string }

export interface SideNavProps {
  selectedView?: SideNavView;
  onSelectView?: (view: SideNavView) => void;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  boards?: SideNavBoardItem[];
  selectedBoardId?: string | null;
  onSelectBoard?: (boardId: string) => void;
  /** When true, admin navigation items are displayed. */
  isAdmin?: boolean;
}

export function SideNav({
  selectedView = 'active-sprint',
  onSelectView,
  collapsed = false,
  onToggleCollapsed,
  boards = [],
  selectedBoardId = null,
  onSelectBoard,
  isAdmin = false,
}: SideNavProps): JSX.Element {
  return (
    <aside className={['hidden h-full flex-shrink-0 flex-col border-r border-outline-variant bg-surface-container-low px-4 py-8 md:flex', collapsed ? 'w-24' : 'w-column-width'].join(' ')} aria-label="Điều hướng bảng" data-testid="side-nav" data-collapsed={collapsed ? 'true' : 'false'}>
      <div className="mb-10 flex items-center gap-3 px-2">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-secondary text-on-secondary"><span className="material-symbols-outlined" aria-hidden="true">dashboard_customize</span></div>
        {!collapsed && <div><h2 className="font-title-sm text-title-sm text-on-surface">Main Workspace</h2><p className="text-[10px] uppercase tracking-widest text-on-surface-variant opacity-70">Product Team</p></div>}
      </div>
      <nav className="flex-1 space-y-2 overflow-y-auto" aria-label="Mục bảng">
        {NAV_ITEMS.map((item) => {
          const current = item.key === selectedView;
          return <a key={item.key} href="#" aria-label={item.label} aria-current={current ? 'page' : undefined} onClick={(event) => { event.preventDefault(); onSelectView?.(item.key); }} className={['flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-all active:scale-95', current ? 'bg-secondary-container font-bold text-secondary-fixed-dim' : 'text-on-surface-variant hover:bg-surface-variant hover:text-on-surface', collapsed ? 'justify-center px-2' : ''].join(' ')}><span className="material-symbols-outlined" aria-hidden="true">{item.icon}</span>{!collapsed && <span className="font-label-caps text-label-caps">{item.label}</span>}</a>;
        })}
        {isAdmin && (
          <div className="mt-4 border-t border-outline-variant pt-4" data-testid="admin-nav-section" aria-label="Admin">
            {!collapsed && <p className="mb-2 px-4 text-[10px] uppercase tracking-widest text-on-surface-variant">Admin</p>}
            {ADMIN_NAV_ITEMS.map((item) => {
              const current = item.key === selectedView;
              return <a key={item.key} href="#" aria-label={item.label} aria-current={current ? 'page' : undefined} onClick={(event) => { event.preventDefault(); onSelectView?.(item.key); }} className={['flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-all active:scale-95', current ? 'bg-secondary-container font-bold text-secondary-fixed-dim' : 'text-on-surface-variant hover:bg-surface-variant hover:text-on-surface', collapsed ? 'justify-center px-2' : ''].join(' ')}><span className="material-symbols-outlined" aria-hidden="true">{item.icon}</span>{!collapsed && <span className="font-label-caps text-label-caps">{item.label}</span>}</a>;
            })}
          </div>
        )}
        {boards.length > 0 && (
          <div className="mt-6 border-t border-outline-variant pt-4" aria-label="Boards" data-testid="board-navigation">
            {!collapsed && <p className="mb-2 px-4 text-[10px] uppercase tracking-widest text-on-surface-variant">Boards</p>}
            <div className="space-y-2">
              {boards.map((board) => {
                const current = board.id === selectedBoardId;
                return (
                  <button
                    key={board.id}
                    type="button"
                    aria-label={`Open board ${board.name}`}
                    aria-current={current ? 'page' : undefined}
                    onClick={() => onSelectBoard?.(board.id)}
                    className={['flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-all active:scale-95', current ? 'bg-primary-container font-bold text-on-primary-container' : 'text-on-surface-variant hover:bg-surface-variant hover:text-on-surface', collapsed ? 'justify-center px-2' : ''].join(' ')}
                  >
                    <span className="material-symbols-outlined" aria-hidden="true">view_kanban</span>
                    {!collapsed && <span className="font-label-caps text-label-caps">{board.name}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </nav>
      <button type="button" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={onToggleCollapsed} className="mt-4 flex items-center justify-center rounded-xl border border-outline-variant px-3 py-2 text-on-surface-variant hover:bg-surface-variant"><span className="material-symbols-outlined" aria-hidden="true">{collapsed ? 'chevron_right' : 'chevron_left'}</span></button>
    </aside>
  );
}
