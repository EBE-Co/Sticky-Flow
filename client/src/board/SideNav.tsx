// <SideNav> — left navigation rail.
import { useI18n } from '../i18n/index.js';

export type SideNavView =
  | 'all-projects'
  | 'active-sprint'
  | 'backlog'
  | 'completed'
  | 'archived'
  | 'account-settings'
  | 'language-settings'
  | 'admin-users'
  | 'admin-tokens'
  | 'admin-audit';

interface NavItem { key: SideNavView; labelKey: string; icon: string }

const NAV_ITEMS: readonly NavItem[] = [
  { key: 'all-projects', labelKey: 'nav.allProjects', icon: 'folder' },
  { key: 'active-sprint', labelKey: 'nav.activeSprint', icon: 'bolt' },
  { key: 'backlog', labelKey: 'nav.backlog', icon: 'list' },
  { key: 'completed', labelKey: 'nav.completed', icon: 'check_circle' },
  { key: 'archived', labelKey: 'nav.archived', icon: 'archive' },
  { key: 'account-settings', labelKey: 'nav.accountSettings', icon: 'manage_accounts' },
  { key: 'language-settings', labelKey: 'nav.languageSettings', icon: 'translate' },
] as const;

/** Admin-only navigation items, visible when the user has admin permissions. */
const ADMIN_NAV_ITEMS: readonly NavItem[] = [
  { key: 'admin-users', labelKey: 'nav.adminUsers', icon: 'group' },
  { key: 'admin-tokens', labelKey: 'nav.adminTokens', icon: 'token' },
  { key: 'admin-audit', labelKey: 'nav.adminAudit', icon: 'policy' },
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
  const { t } = useI18n();
  return (
    <aside className={['hidden h-full flex-shrink-0 flex-col border-r border-outline-variant bg-surface-container-low px-4 py-8 md:flex', collapsed ? 'w-24' : 'w-column-width'].join(' ')} aria-label={t('nav.boardNavigation')} data-testid="side-nav" data-collapsed={collapsed ? 'true' : 'false'}>
      <div className="mb-10 flex items-center gap-3 px-2">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-secondary text-on-secondary"><span className="material-symbols-outlined" aria-hidden="true">dashboard_customize</span></div>
        {!collapsed && <div><h2 className="font-title-sm text-title-sm text-on-surface">{t('nav.mainWorkspace')}</h2><p className="text-[10px] uppercase tracking-widest text-on-surface-variant opacity-70">{t('nav.productTeam')}</p></div>}
      </div>
      <nav className="flex-1 space-y-2 overflow-y-auto" aria-label={t('nav.boardItems')}>
        {NAV_ITEMS.map((item) => {
          const current = item.key === selectedView;
          const label = t(item.labelKey);
          return <a key={item.key} href="#" aria-label={label} aria-current={current ? 'page' : undefined} onClick={(event) => { event.preventDefault(); onSelectView?.(item.key); }} className={['flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-all active:scale-95', current ? 'bg-secondary-container font-bold text-secondary-fixed-dim' : 'text-on-surface-variant hover:bg-surface-variant hover:text-on-surface', collapsed ? 'justify-center px-2' : ''].join(' ')}><span className="material-symbols-outlined" aria-hidden="true">{item.icon}</span>{!collapsed && <span className="font-label-caps text-label-caps">{label}</span>}</a>;
        })}
        {isAdmin && (
          <div className="mt-4 border-t border-outline-variant pt-4" data-testid="admin-nav-section" aria-label={t('nav.adminSection')}>
            {!collapsed && <p className="mb-2 px-4 text-[10px] uppercase tracking-widest text-on-surface-variant">{t('nav.adminSection')}</p>}
            {ADMIN_NAV_ITEMS.map((item) => {
              const current = item.key === selectedView;
              const label = t(item.labelKey);
              return <a key={item.key} href="#" aria-label={label} aria-current={current ? 'page' : undefined} onClick={(event) => { event.preventDefault(); onSelectView?.(item.key); }} className={['flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-all active:scale-95', current ? 'bg-secondary-container font-bold text-secondary-fixed-dim' : 'text-on-surface-variant hover:bg-surface-variant hover:text-on-surface', collapsed ? 'justify-center px-2' : ''].join(' ')}><span className="material-symbols-outlined" aria-hidden="true">{item.icon}</span>{!collapsed && <span className="font-label-caps text-label-caps">{label}</span>}</a>;
            })}
          </div>
        )}
        {boards.length > 0 && (
          <div className="mt-6 border-t border-outline-variant pt-4" aria-label={t('nav.boards')} data-testid="board-navigation">
            {!collapsed && <p className="mb-2 px-4 text-[10px] uppercase tracking-widest text-on-surface-variant">{t('nav.boards')}</p>}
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
      <button type="button" aria-label={collapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')} onClick={onToggleCollapsed} className="mt-4 flex items-center justify-center rounded-xl border border-outline-variant px-3 py-2 text-on-surface-variant hover:bg-surface-variant"><span className="material-symbols-outlined" aria-hidden="true">{collapsed ? 'chevron_right' : 'chevron_left'}</span></button>
    </aside>
  );
}
