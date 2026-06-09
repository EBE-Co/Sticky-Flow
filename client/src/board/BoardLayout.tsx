// <BoardLayout> — the authenticated StickyFlow board.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Column, Task, TaskFilter, ViewMode } from '@kanban/domain';
import { applyTaskFilter } from '@kanban/domain';
import { apiClient, type ApiClient, type Board, type Project, type ProjectMember } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.js';
import { useI18n } from '../i18n/index.js';
import { SideNav, type SideNavView } from './SideNav.js';
import { AccountSettingsPanel } from './AccountSettingsPanel.js';
import { LanguageSettingsPanel } from './LanguageSettingsPanel.js';
import { McpTokenAdminUI } from './McpTokenAdminUI.js';
import { AccountManagementUI } from './AccountManagementUI.js';
import { AuditLogUI } from './AuditLogUI.js';
import { TaskCreateDialog, type TaskCreateValues } from './TaskCreateDialog.js';
import { TopNav } from './TopNav.js';
import { BoardArea } from './BoardArea.js';
import { arrangeLanes, backlogTasks, distinctCreators } from './boardModel.js';
import { useBoardData } from './useBoardData.js';
import { useBoardMoves } from './useBoardMoves.js';
import { useSyncChannel, type SocketFactory } from './useSyncChannel.js';

const EMPTY_FILTER: TaskFilter = { titleQuery: '', creatorId: null };

export interface BoardLayoutProps {
  client?: ApiClient;
  onOpenTask?: (task: Task) => void;
  onAddTask?: (column?: Column) => void;
  socketFactory?: SocketFactory;
}

function isDoneTask(task: Task): boolean {
  const normalized = task.status.trim().toLowerCase();
  return normalized === 'done' || normalized === 'completed';
}

function ManagementPanel({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <main className="flex-1 overflow-auto p-gutter" data-testid="management-view">
      <section className="mx-auto max-w-5xl rounded-3xl bg-surface-container p-6 shadow-sm">
        <h1 className="mb-6 font-title-lg text-title-lg text-on-surface">{title}</h1>
        {children}
      </section>
    </main>
  );
}

function ProjectsView({
  client,
  projects,
  onProjectsChanged,
}: {
  client: ApiClient;
  projects: Project[];
  onProjectsChanged: (projects: Project[]) => void;
}): JSX.Element {
  const { t } = useI18n();
  const visibleProjects = projects.filter((project) => project.archived !== true);
  const [draftName, setDraftName] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [memberInputs, setMemberInputs] = useState<Record<string, string>>({});
  const [membersByProject, setMembersByProject] = useState<Record<string, ProjectMember[]>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (client.listProjectMembers === undefined) return;
    for (const project of visibleProjects) {
      void client.listProjectMembers(project.id).then((members) => {
        setMembersByProject((current) => ({ ...current, [project.id]: members }));
      }).catch(() => undefined);
    }
  }, [client, visibleProjects.map((project) => project.id).join('|')]);

  const refreshMembers = async (projectId: string): Promise<void> => {
    if (client.listProjectMembers !== undefined) {
      const members = await client.listProjectMembers(projectId);
      setMembersByProject((current) => ({ ...current, [projectId]: members }));
    }
  };

  const refreshProjects = async (): Promise<void> => {
    if (client.listProjects !== undefined) {
      onProjectsChanged(await client.listProjects());
    }
  };

  const createProject = async (): Promise<void> => {
    if (client.createProject === undefined || draftName.trim() === '') return;
    setError(null);
    try {
      const created = await client.createProject({ name: draftName.trim(), description: draftDescription.trim() === '' ? undefined : draftDescription.trim() });
      setDraftName('');
      setDraftDescription('');
      onProjectsChanged([...projects.filter((project) => project.id !== created.id), created]);
      await refreshProjects();
    } catch {
      setError(t('error.projectCreate'));
    }
  };

  const renameProject = async (project: Project): Promise<void> => {
    if (client.updateProject === undefined) return;
    const nextName = window.prompt(t('project.projectName'), project.name);
    if (nextName === null || nextName.trim() === '') return;
    setError(null);
    try {
      const updated = await client.updateProject(project.id, { name: nextName.trim() });
      onProjectsChanged(projects.map((item) => item.id === updated.id ? updated : item));
      await refreshProjects();
    } catch {
      setError(t('error.projectUpdate'));
    }
  };

  const deleteProject = async (project: Project): Promise<void> => {
    if (client.deleteProject === undefined) return;
    const confirmed = window.confirm(t('project.deleteConfirm', { name: project.name }));
    if (!confirmed) return;
    setError(null);
    try {
      await client.deleteProject(project.id);
      onProjectsChanged(projects.filter((item) => item.id !== project.id));
      await refreshProjects();
    } catch {
      setError(t('error.projectDelete'));
    }
  };

  const addMember = async (project: Project): Promise<void> => {
    if (client.addProjectMember === undefined) return;
    const userId = memberInputs[project.id]?.trim();
    if (userId === undefined || userId === '') return;
    setError(null);
    try {
      await client.addProjectMember(project.id, { userId });
      setMemberInputs((current) => ({ ...current, [project.id]: '' }));
      await refreshMembers(project.id);
      await refreshProjects();
    } catch {
      setError(t('error.memberAdd'));
    }
  };

  const removeMember = async (project: Project, member: ProjectMember): Promise<void> => {
    if (client.removeProjectMember === undefined) return;
    setError(null);
    try {
      await client.removeProjectMember(project.id, member.userId);
      setMembersByProject((current) => ({
        ...current,
        [project.id]: (current[project.id] ?? []).filter((item) => item.userId !== member.userId),
      }));
      await refreshMembers(project.id);
      await refreshProjects();
    } catch {
      setError(t('error.memberRemove'));
    }
  };

  return (
    <ManagementPanel title={t('project.allProjects')}>
      <div className="mb-6 rounded-2xl border border-outline-variant bg-surface p-4" data-testid="project-create-form">
        <h2 className="mb-3 font-title-md text-title-md">{t('project.createProject')}</h2>
        <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
          <input aria-label={t('project.projectName')} value={draftName} onChange={(event) => setDraftName(event.target.value)} className="rounded-xl bg-surface-container-high px-3 py-2" />
          <input aria-label={t('project.projectDescription')} value={draftDescription} onChange={(event) => setDraftDescription(event.target.value)} className="rounded-xl bg-surface-container-high px-3 py-2" />
          <button type="button" onClick={() => void createProject()} className="rounded-xl bg-primary px-4 py-2 text-on-primary">{t('project.createProject')}</button>
        </div>
      </div>
      {error !== null && <p role="alert" className="mb-4 text-body-sm text-error">{error}</p>}
      <ul className="space-y-3" data-testid="project-list">
        {visibleProjects.map((project) => (
          <li key={project.id} className="rounded-2xl border border-outline-variant bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-title-md text-title-md">{project.name}</h2>
                {project.description !== undefined && <p className="text-body-sm text-on-surface-variant">{project.description}</p>}
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => void renameProject(project)} className="rounded-lg border border-outline px-3 py-1 text-body-sm">{t('common.update')}</button>
                <button type="button" onClick={() => void deleteProject(project)} className="rounded-lg bg-error px-3 py-1 text-body-sm text-on-error">{t('common.delete')}</button>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2" data-testid="membership-controls">
              <input aria-label={t('project.memberUserId', { name: project.name })} value={memberInputs[project.id] ?? ''} onChange={(event) => setMemberInputs((current) => ({ ...current, [project.id]: event.target.value }))} className="rounded-xl bg-surface-container-high px-3 py-2" />
              <button type="button" onClick={() => void addMember(project)} className="rounded-xl border border-outline px-3 py-2">{t('project.addMember')}</button>
            </div>
            <ul className="mt-3 space-y-2" aria-label={t('project.membersFor', { name: project.name })} data-testid="project-member-list">
              {(membersByProject[project.id] ?? []).map((member) => {
                const label = member.displayName ?? member.username ?? member.userId;
                return (
                  <li key={member.userId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-container-high px-3 py-2">
                    <span className="text-body-sm text-on-surface">{label}{member.role !== undefined && <span className="text-on-surface-variant"> · {member.role}</span>}</span>
                    <button type="button" onClick={() => void removeMember(project, member)} className="rounded-lg border border-outline px-3 py-1 text-body-sm">{t('project.removeMember')}</button>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
      {visibleProjects.length === 0 && <p className="text-body-md text-on-surface-variant">{t('project.noProjects')}</p>}
    </ManagementPanel>
  );
}

function TaskListView({ title, tasks }: { title: string; tasks: Task[] }): JSX.Element {
  const { t } = useI18n();
  return (
    <ManagementPanel title={title}>
      <ul className="space-y-3" data-testid="task-management-list">
        {tasks.map((task) => (
          <li key={task.id} className="rounded-2xl border border-outline-variant bg-surface p-4">
            <p className="font-title-sm text-title-sm">{task.title}</p>
            <p className="text-body-sm text-on-surface-variant">{t('task.status', { status: task.status })}</p>
          </li>
        ))}
      </ul>
      {tasks.length === 0 && <p className="text-body-md text-on-surface-variant">{t('task.noMatchingRecords')}</p>}
    </ManagementPanel>
  );
}

function CreateBoardDialog({
  client,
  projects,
  onClose,
  onCreated,
}: {
  client: ApiClient;
  projects: Project[];
  onClose: () => void;
  onCreated: (board: Board) => void;
}): JSX.Element {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (): Promise<void> => {
    if (name.trim() === '' || client.createBoard === undefined) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await client.createBoard({ name: name.trim(), projectId: projectId === '' ? null : projectId });
      onCreated(created);
    } catch {
      setError(t('board.createBoardError'));
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/50 px-margin-page">
      <section role="dialog" aria-modal="true" aria-labelledby="create-board-title" className="w-full max-w-md rounded-3xl bg-surface-container p-6 text-on-surface shadow-xl">
        <h2 id="create-board-title" className="mb-4 font-title-lg text-title-lg">{t('board.createBoardTitle')}</h2>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-label-caps uppercase text-on-surface-variant">
            {t('board.boardName')}
            <input aria-label={t('board.boardName')} value={name} onChange={(event) => setName(event.target.value)} className="rounded-lg border border-outline bg-surface px-3 py-2 text-body-md normal-case text-on-surface" />
          </label>
          {projects.length > 0 && (
            <label className="flex flex-col gap-1 text-label-caps uppercase text-on-surface-variant">
              {t('board.project')}
              <select aria-label="Board project" value={projectId} onChange={(event) => setProjectId(event.target.value)} className="rounded-lg border border-outline bg-surface px-3 py-2 text-body-md normal-case text-on-surface">
                <option value="">{t('board.personalWorkspace')}</option>
                {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
            </label>
          )}
          {error !== null && <p role="alert" className="text-body-sm text-error">{error}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border border-outline px-4 py-2">{t('common.cancel')}</button>
            <button type="button" onClick={() => void submit()} disabled={submitting || name.trim() === ''} className="rounded-lg bg-primary px-4 py-2 text-on-primary disabled:opacity-60">{submitting ? t('board.creating') : t('board.createBoardSubmit')}</button>
          </div>
        </div>
      </section>
    </div>
  );
}

export function BoardLayout({
  client = apiClient,
  onOpenTask,
  onAddTask,
  socketFactory,
}: BoardLayoutProps): JSX.Element {
  const { user, logout } = useAuth();
  const { t } = useI18n();
  const { status, columns, tasks, hasData, error, reload, setTasks, setColumns } = useBoardData(client);
  const sync = useSyncChannel({ setTasks, setColumns, reload, enabled: hasData, socketFactory });

  const [filter, setFilter] = useState<TaskFilter>(EMPTY_FILTER);
  const [viewMode, setViewMode] = useState<ViewMode>('Humanize');
  const [selectedView, setSelectedView] = useState<SideNavView>('active-sprint');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [boardDialogOpen, setBoardDialogOpen] = useState(false);
  const [taskDialogColumn, setTaskDialogColumn] = useState<Column | null>(null);
  const [taskCreateBusy, setTaskCreateBusy] = useState(false);
  const [taskCreateError, setTaskCreateError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [boards, setBoards] = useState<Board[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const { moveTask, moveError, clearMoveError } = useBoardMoves({ client, tasks, setTasks });
  const creators = useMemo(() => distinctCreators(tasks), [tasks]);
  const visibleTasks = useMemo(() => applyTaskFilter(tasks, filter), [tasks, filter]);
  const isBacklogView = selectedView === 'backlog';
  // Backlog shows only not-yet-started/unscheduled work; Active Sprint (and any
  // selected board) shows the full working board (Bug 3 — distinct views).
  const displayTasks = useMemo(
    () => (isBacklogView ? backlogTasks(columns, visibleTasks) : visibleTasks),
    [isBacklogView, columns, visibleTasks],
  );
  const lanes = useMemo(() => arrangeLanes(columns, displayTasks, viewMode), [columns, displayTasks, viewMode]);
  const noFilterMatches = hasData && displayTasks.length === 0;
  const [archivedFromApi, setArchivedFromApi] = useState<Task[] | null>(null);
  const [completedFromApi, setCompletedFromApi] = useState<Task[] | null>(null);
  const archivedTasks = useMemo(() => archivedFromApi ?? tasks.filter((task) => task.archived === true), [archivedFromApi, tasks]);
  const completedTasks = useMemo(() => completedFromApi ?? tasks.filter(isDoneTask), [completedFromApi, tasks]);

  useEffect(() => {
    if (client.listProjects === undefined) return;
    void client.listProjects().then(setProjects).catch(() => undefined);
  }, [client]);

  useEffect(() => {
    if (selectedView === 'archived' && client.listArchivedTasks !== undefined) {
      void client.listArchivedTasks().then((result) => setArchivedFromApi(result.filter((task) => task.archived === true))).catch(() => undefined);
    }
    if (selectedView === 'completed' && client.listCompletedTasks !== undefined) {
      void client.listCompletedTasks().then((result) => setCompletedFromApi(result.filter(isDoneTask))).catch(() => undefined);
    }
  }, [client, selectedView]);

  const handleCreatedBoard = (board: Board): void => {
    setBoards((existing) => [...existing.filter((item) => item.id !== board.id), board]);
    setSelectedBoardId(board.id);
    setSelectedView('active-sprint');
    setBoardDialogOpen(false);
  };

  const beginTaskCreate = (columnId: string): void => {
    const target = columns.find((column) => column.id === columnId);
    if (target !== undefined) {
      setTaskCreateError(null);
      setTaskDialogColumn(target);
    }
    onAddTask?.(target);
  };

  const submitTaskCreate = async (values: TaskCreateValues): Promise<void> => {
    if (taskDialogColumn === null || client.createTask === undefined) {
      setTaskCreateError(t('task.createNotAvailable'));
      return;
    }
    setTaskCreateBusy(true);
    setTaskCreateError(null);
    try {
      const task = await client.createTask({ ...values, columnId: taskDialogColumn.id, boardId: selectedBoardId ?? undefined });
      setTasks((existing) => [...existing.filter((item) => item.id !== task.id), task]);
      setTaskDialogColumn(null);
    } catch (err) {
      setTaskCreateError(err instanceof Error ? err.message : t('task.createError'));
    } finally {
      setTaskCreateBusy(false);
    }
  };

  const showInitialLoading = status === 'loading' && !hasData;
  const showFatalError = status === 'error' && !hasData;
  const showInlineError = status === 'error' && hasData;

  let mainContent: ReactNode;
  if (showInitialLoading) {
    mainContent = (
      <main className="flex flex-1 items-center justify-center" data-testid="board-loading">
        <p className="text-body-md text-on-surface-variant" role="status">{t('board.loading')}</p>
      </main>
    );
  } else if (showFatalError) {
    mainContent = (
      <main className="flex flex-1 flex-col items-center justify-center gap-4 px-margin-page text-center" role="alert" data-testid="board-error">
        <span className="material-symbols-outlined text-4xl text-error" aria-hidden="true">cloud_off</span>
        <p className="text-body-md text-on-surface-variant">{error ?? t('board.error')}</p>
        <button type="button" onClick={reload} className="rounded-lg bg-primary px-4 py-2 text-title-sm text-on-primary transition-opacity hover:opacity-90">{t('board.retry')}</button>
      </main>
    );
  } else if (selectedView === 'all-projects') {
    mainContent = <ProjectsView client={client} projects={projects} onProjectsChanged={setProjects} />;
  } else if (selectedView === 'archived') {
    mainContent = <TaskListView title={t('nav.archived')} tasks={archivedTasks} />;
  } else if (selectedView === 'completed') {
    mainContent = <TaskListView title={t('nav.completed')} tasks={completedTasks} />;
  } else if (selectedView === 'account-settings') {
    mainContent = <AccountSettingsPanel client={client} user={user} />;
  } else if (selectedView === 'language-settings') {
    mainContent = (
      <ManagementPanel title={t('settings.language.title')}>
        <LanguageSettingsPanel />
      </ManagementPanel>
    );
  } else if (selectedView === 'admin-users' || selectedView === 'admin-tokens' || selectedView === 'admin-audit') {
    if (user?.isAdmin !== true) {
      mainContent = (
        <ManagementPanel title={t('admin.accessDenied')}>
          <p className="text-body-md text-error">{t('admin.noPermission')}</p>
        </ManagementPanel>
      );
    } else if (selectedView === 'admin-tokens') {
      mainContent = (
        <ManagementPanel title={t('admin.mcpTokens')}>
          <McpTokenAdminUI client={client} />
        </ManagementPanel>
      );
    } else if (selectedView === 'admin-users') {
      mainContent = (
        <ManagementPanel title={t('admin.userManagement')}>
          <AccountManagementUI client={client} />
        </ManagementPanel>
      );
    } else {
      mainContent = (
        <ManagementPanel title={t('admin.auditLog')}>
          <AuditLogUI client={client} />
        </ManagementPanel>
      );
    }
  } else {
    mainContent = (
      <>
        {selectedBoardId !== null && (
          <div className="bg-surface-container-high px-gutter py-2 text-body-sm text-on-surface-variant" data-testid="selected-board">
            {t('board.selectedBoard', { name: boards.find((board) => board.id === selectedBoardId)?.name ?? selectedBoardId })}
          </div>
        )}
        <BoardArea
          lanes={lanes}
          onOpenTask={onOpenTask}
          onAddTask={beginTaskCreate}
          onTaskDrop={(taskId, columnId) => moveTask(taskId, columnId)}
          banner={
            isBacklogView ? (
              <div
                className="mb-gutter rounded-lg border border-outline-variant bg-surface-container px-4 py-3 text-on-surface"
                data-testid="backlog-banner"
              >
                <p className="font-title-sm text-title-sm">{t('board.backlogHeading')}</p>
                <p className="text-body-sm text-on-surface-variant">{t('board.backlogDescription')}</p>
              </div>
            ) : undefined
          }
          noFilterMatches={noFilterMatches}
        />
      </>
    );
  }

  return (
    <div className="flex h-screen overflow-hidden bg-background text-on-surface">
      <SideNav
        selectedView={selectedView}
        onSelectView={setSelectedView}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed((collapsed) => !collapsed)}
        boards={boards}
        selectedBoardId={selectedBoardId}
        onSelectBoard={(boardId) => {
          setSelectedBoardId(boardId);
          setSelectedView('active-sprint');
        }}
        isAdmin={user?.isAdmin === true}
      />

      <div className="flex flex-1 flex-col overflow-hidden">
        <TopNav
          titleQuery={filter.titleQuery}
          onTitleQueryChange={(titleQuery) => setFilter((prev) => ({ ...prev, titleQuery }))}
          creators={creators}
          creatorId={filter.creatorId}
          onCreatorChange={(creatorId) => setFilter((prev) => ({ ...prev, creatorId }))}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          syncStatus={sync.status}
          userName={user?.displayName}
          onLogout={() => void logout()}
        />

        {showInlineError && (
          <div role="alert" className="flex items-center justify-between gap-4 bg-error-container px-gutter py-2 text-body-sm text-on-error-container">
            <span>{error ?? t('board.error')}</span>
            <button type="button" onClick={reload} className="rounded-lg border border-on-error-container/40 px-3 py-1 font-semibold transition-colors hover:bg-on-error-container/10">{t('board.retry')}</button>
          </div>
        )}

        {moveError !== null && (
          <div role="alert" className="flex items-center justify-between gap-4 bg-error-container px-gutter py-2 text-body-sm text-on-error-container" data-testid="move-error">
            <span>{moveError}</span>
            <button type="button" onClick={clearMoveError} aria-label={t('board.closeNotificationLabel')} className="rounded-lg border border-on-error-container/40 px-3 py-1 font-semibold transition-colors hover:bg-on-error-container/10">{t('board.closeNotification')}</button>
          </div>
        )}

        {mainContent}
      </div>

      <button
        type="button"
        onClick={() => setBoardDialogOpen(true)}
        aria-label={t('board.createBoard')}
        title={t('board.createBoard')}
        className="fixed bottom-8 right-8 z-20 flex h-14 w-14 items-center justify-center rounded-full bg-secondary text-on-secondary shadow-lg transition-transform hover:scale-110 active:scale-90"
      >
        <span className="material-symbols-outlined" aria-hidden="true">add</span>
      </button>

      {boardDialogOpen && (
        <CreateBoardDialog
          client={client}
          projects={projects.filter((project) => project.archived !== true)}
          onClose={() => setBoardDialogOpen(false)}
          onCreated={handleCreatedBoard}
        />
      )}

      {taskDialogColumn !== null && (
        <TaskCreateDialog
          column={taskDialogColumn}
          busy={taskCreateBusy}
          error={taskCreateError}
          onCancel={() => setTaskDialogColumn(null)}
          onSubmit={(values) => void submitTaskCreate(values)}
        />
      )}

    </div>
  );
}

