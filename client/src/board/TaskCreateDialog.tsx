import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Column } from '@kanban/domain';
import { useI18n } from '../i18n/index.js';

export interface TaskCreateValues {
  title: string;
  description?: string;
  category?: string;
}

export interface TaskCreateDialogProps {
  column: Column;
  busy?: boolean;
  error?: string | null;
  onSubmit: (values: TaskCreateValues) => void;
  onCancel: () => void;
}

export function TaskCreateDialog({
  column,
  busy = false,
  error = null,
  onSubmit,
  onCancel,
}: TaskCreateDialogProps): JSX.Element {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (trimmedTitle.length === 0 || busy) {
      return;
    }
    onSubmit({
      title: trimmedTitle,
      description: description.trim(),
      category: category.trim(),
    });
  };

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 px-4">
      <form
        aria-label={t('task.createFormLabel', { column: column.name })}
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-[#2C2C2C] bg-[#1E1E1E] p-5 shadow-xl"
      >
        <div className="mb-4">
          <h2 className="text-title-md text-on-surface">{t('task.addTask')}</h2>
          <p className="text-body-sm text-on-surface-variant">{t('task.column', { name: column.name })}</p>
        </div>
        <label className="mb-3 block text-body-sm text-on-surface-variant">
          {t('task.title')}
          <input
            ref={titleRef}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={200}
            required
            className="mt-1 w-full rounded-lg border border-[#2C2C2C] bg-background px-3 py-2 text-on-surface outline-none focus:border-primary"
          />
        </label>

        <label className="mb-3 block text-body-sm text-on-surface-variant">
          {t('task.description')}
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={2000}
            rows={3}
            className="mt-1 w-full rounded-lg border border-[#2C2C2C] bg-background px-3 py-2 text-on-surface outline-none focus:border-primary"
          />
        </label>

        <label className="mb-4 block text-body-sm text-on-surface-variant">
          {t('task.category')}
          <input
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            maxLength={50}
            className="mt-1 w-full rounded-lg border border-[#2C2C2C] bg-background px-3 py-2 text-on-surface outline-none focus:border-primary"
          />
        </label>

        {error !== null && (
          <p role="alert" className="mb-3 rounded-lg bg-error-container px-3 py-2 text-body-sm text-on-error-container">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-lg border border-[#2C2C2C] px-4 py-2 text-title-sm text-on-surface-variant hover:bg-surface-variant"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={busy || title.trim().length === 0}
            className="rounded-lg bg-primary px-4 py-2 text-title-sm text-on-primary transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy ? t('task.creating') : t('task.create')}
          </button>
        </div>
      </form>
    </div>
  );
}
