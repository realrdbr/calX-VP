import { useState, useEffect, useId, useRef, FormEvent, ChangeEvent, DragEvent, CSSProperties } from 'react';
import { addDays, differenceInCalendarDays, format } from 'date-fns';
import { de } from 'date-fns/locale';
import { AlertTriangle, ChevronDown, Paperclip, X } from 'lucide-react';
import { AppEvent, Attachment, Course, COURSES as DEFAULT_COURSES, UserPreferences, EventCategory } from '../types';
import { uploadFile } from '../lib/api';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSave: (eventData: any) => void;
  completed?: boolean;
  onCompletionChange?: (completed: boolean) => Promise<void>;
  onDelete?: () => void;
  initialDate?: Date | null;
  initialTime?: string;
  event?: AppEvent;
  userCourses: string[];
  allCourses?: Course[];
  categories?: EventCategory[];
  username: string;
  preferences: UserPreferences;
  isReadOnly?: boolean;
  canEdit?: boolean;
  isAdmin?: boolean;
  conflict?: boolean;
  onDismissConflict?: () => void;
  onSaveAsNew?: (eventData: any) => void;
}

export default function EventModal({ isOpen, onClose, onSave, onDelete, initialDate, initialTime, event, userCourses, allCourses = DEFAULT_COURSES, categories = [], username, preferences, isReadOnly = false, canEdit = false, isAdmin = false, conflict = false, onDismissConflict, onSaveAsNew, completed = false, onCompletionChange }: Props) {
  // If editing an existing event or read-only, default to view mode.
  const [isViewMode, setIsViewMode] = useState(!!event || isReadOnly);

  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [showTime, setShowTime] = useState(false);
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [courseId, setCourseId] = useState('ALLGEMEIN');
  const [type, setType] = useState<string>('SONSTIGES');
  const [description, setDescription] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const fileInputId = useId();

  const completionPending = useRef(false);
  const [completionSaving, setCompletionSaving] = useState(false);
  const [completionError, setCompletionError] = useState('');
  const [optimisticCompleted, setOptimisticCompleted] = useState<boolean | null>(null);
  const changeCompletion = async (checked: boolean) => {
    if (!onCompletionChange || completionPending.current) return;
    completionPending.current = true;
    setCompletionSaving(true);
    setCompletionError('');
    setOptimisticCompleted(checked);
    try {
      await onCompletionChange(checked);
    } catch (error) {
      setCompletionError(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.');
    } finally {
      setOptimisticCompleted(null);
      setCompletionSaving(false);
      completionPending.current = false;
    }
  };

  const panelStyle = { '--event-accent': preferences.accentColor } as CSSProperties;

  useEffect(() => {
    if (event) {
      setTitle(event.title);
      setDate(event.date);
      setEndDate(event.endDate || '');
      setStartTime(event.startTime || '');
      setEndTime(event.endTime || '');
      setShowTime(!!(event.startTime || event.endTime));
      const eventCategory = categories.find(category => category.id === event.type);
      setCourseId(eventCategory?.isPrivate ? `PRIVATE:${eventCategory.id}` : event.courseId);
      setType(event.type);
      setDescription(event.description || '');
      setAttachments(event.attachments || []);
      setIsViewMode(true);
    } else if (initialDate) {
      setTitle('');
      setDate(format(initialDate, 'yyyy-MM-dd'));
      setEndDate('');
      setStartTime(initialTime || '');
      setEndTime('');
      setShowTime(!!initialTime);
      setCourseId('ALLGEMEIN');
      setType('SONSTIGES');
      setDescription('');
      setAttachments([]);
      setShowDeleteConfirm(false);
      setIsViewMode(false);
    }
  }, [event, initialDate, categories]);

  useEffect(() => {
    if (event || isAdmin || categories.length === 0) return;
    const selectableCategory = categories.find(category => !category.isPrivate && !category.locked)
      || categories.find(category => category.isPrivate);
    const currentCategory = categories.find(category => category.id === type);
    const currentIsSelectable = !!currentCategory
      && (currentCategory.isPrivate || !currentCategory.locked);
    if (!currentIsSelectable && selectableCategory) {
      setType(selectableCategory.id);
      if (selectableCategory.isPrivate) setCourseId(`PRIVATE:${selectableCategory.id}`);
    }
  }, [categories, event, isAdmin, type]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (isReadOnly) return;
    const normalizedEndDate = endDate && endDate >= date && endDate !== date ? endDate : null;
    const selectedCategory = categories.find(category => category.id === type);
    const normalizedCourseId = selectedCategory?.isPrivate ? `PRIVATE:${selectedCategory.id}` : courseId;
    onSave({
      title,
      date,
      endDate: normalizedEndDate,
      startTime: showTime && startTime ? startTime : undefined,
      endTime: showTime && endTime ? endTime : undefined,
      courseId: normalizedCourseId,
      type,
      description,
      attachments
    });
  };

  const handleStartDateChange = (nextDate: string) => {
    if (!nextDate) {
      setDate('');
      return;
    }
    setDate(previousDate => {
      setEndDate(previousEndDate => {
        if (!previousEndDate || !previousDate) return previousEndDate;
        const duration = Math.max(0, differenceInCalendarDays(
          new Date(`${previousEndDate}T12:00:00`),
          new Date(`${previousDate}T12:00:00`),
        ));
        return format(addDays(new Date(`${nextDate}T12:00:00`), duration), 'yyyy-MM-dd');
      });
      return nextDate;
    });
  };

  const uploadFiles = (files: FileList | File[]) => {
    const MAX_FILE_SIZE_MB = 10;
    const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

    Array.from(files).forEach((file: File) => {
      if (file.size > MAX_FILE_SIZE_BYTES) {
        alert(`Die Datei "${file.name}" ist zu groß (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximal erlaubt sind ${MAX_FILE_SIZE_MB} MB.`);
        return;
      }

      const reader = new FileReader();
      reader.onload = async (event) => {
        const base64 = event.target?.result as string;
        try {
          const privateAttachment = !!categories.find(category => category.id === type)?.isPrivate;
          const uploaded = await uploadFile(file.name, file.type, base64, privateAttachment);
          setAttachments(prev => [...prev, uploaded]);
        } catch (err) {
          console.error('File upload failed:', err);
          alert('Upload der Datei fehlgeschlagen.');
        }
      };
      reader.readAsDataURL(file);
    });
  };

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files?.length) uploadFiles(files);
    e.target.value = '';
  };

  const handleFileDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    if (e.dataTransfer.files?.length) uploadFiles(e.dataTransfer.files);
  };

  const removeAttachment = (id: string) => {
    setAttachments(prev => prev.filter(a => a.id !== id));
  };

  const downloadAttachment = async (attachment: Attachment) => {
    const href = attachment.url || attachment.data;
    if (!href) return;
    try {
      const response = await fetch(href);
      if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
        throw new Error('Anhang nicht verfügbar');
      }
      const blob = new Blob([await response.arrayBuffer()], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = attachment.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      alert('Der Anhang konnte nicht heruntergeladen werden. Möglicherweise fehlt die Datei und muss erneut hochgeladen werden.');
    }
  };

  const availableCourses = isAdmin
    ? allCourses
    : allCourses.filter(c => userCourses.includes(c.id) || (c.id === 'Chor' && userCourses.includes('CHO')) || (c.id === 'CHO' && userCourses.includes('Chor')));

  const getCourseDisplayName = (cId: string) => {
    if (cId.startsWith('PRIVATE:')) {
      return categories.find(category => category.id === cId.slice('PRIVATE:'.length))?.name || 'Privat';
    }
    if (!cId || cId === 'ALLGEMEIN') return 'Allgemein';
    if (cId === 'CHO' || cId === 'Chor') return 'Chor (AG)';
    const found = allCourses.find(c => c.id === cId);
    return found ? `${found.name} (${found.teacher})` : cId;
  };

  const selectedCategory = categories.find(category => category.id === type);
  const privateCategory = categories.find(category => category.id === type && category.isPrivate);
  const isPrivateCategory = !!privateCategory;
  const selectedCourseDisplay = privateCategory?.name || getCourseDisplayName(courseId);

  const formatDateLabel = (value: string) => {
    if (!value) return '';
    const parsed = new Date(`${value}T12:00:00`);
    return Number.isNaN(parsed.getTime()) ? value : format(parsed, 'dd.MM.yyyy', { locale: de });
  };

  if (isViewMode) {
    return (
      <div className="cal-modal event-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-3">
        <div className="cal-modal-panel event-modal-panel flex w-full flex-col" style={panelStyle}>
          <div className="event-modal-head">
            <h2>Termindetails</h2>
            <button type="button" onClick={onClose} className="event-modal-close" aria-label="Dialog schließen">
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="event-view-content overflow-y-auto">
            <section className="event-view-summary">
              <h3>{title}</h3>
              <div className="event-view-when">
                <span>{formatDateLabel(date)}{endDate && endDate !== date ? ` – ${formatDateLabel(endDate)}` : ''}</span>
                {(startTime || endTime) && (
                  <span className="event-view-time">
                    {startTime || '--:--'}{endTime ? ` – ${endTime}` : ''} Uhr
                  </span>
                )}
              </div>
            </section>

            <dl className="event-view-meta">
              <div>
                <dt>Typ</dt>
                <dd>{selectedCategory?.name || type}</dd>
              </div>
              <div>
                <dt>Kurs</dt>
                <dd>{selectedCourseDisplay}</dd>
              </div>
            </dl>

            {event && onCompletionChange && (
              <section className="event-view-completion">
                <label>
                  <input type="checkbox"
                    checked={optimisticCompleted ?? completed} disabled={completionSaving}
                    onChange={e => void changeCompletion(e.target.checked)} />
                  <span>Als erledigt markieren</span>
                </label>
                {completionSaving && <p role="status">Wird gespeichert …</p>}
                {completionError && <p role="alert">{completionError}</p>}
              </section>
            )}

            {description && (
              <section className="event-view-section">
                <span className="event-view-section-title">Notizen</span>
                <p className="event-view-notes-body">{description}</p>
              </section>
            )}

            {attachments.length > 0 && (
              <section className="event-view-section">
                <span className="event-view-section-title">Dateien</span>
                <div className="event-view-attachments">
                  {attachments.map(att => (
                    <button
                      key={att.id}
                      type="button"
                      className="event-view-attachment"
                      onClick={() => downloadAttachment(att)}
                      title={att.filename}
                    >
                      {att.filename}
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>

          <div className="event-modal-view-footer">
            {isReadOnly && (
              <span className="event-readonly-badge">Nur Lesezugriff</span>
            )}
            <div className="event-modal-action-group ml-auto">
              <button type="button" onClick={onClose} className="event-modal-secondary">
                Schließen
              </button>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => setIsViewMode(false)}
                  className="event-modal-primary"
                >
                  Bearbeiten
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Edit Mode
  return (
    <div className="cal-modal event-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-3">
      <div className="cal-modal-panel event-modal-panel flex w-full flex-col" style={panelStyle}>
        <div className="event-modal-head">
          <h2>{event ? 'Termin bearbeiten' : 'Neuer Termin'}</h2>
          <button type="button" onClick={onClose} className="event-modal-close" aria-label="Dialog schließen">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="event-modal-form overflow-y-auto">
          {conflict && (
            <div role="alert" className="event-conflict">
              <AlertTriangle size={18} aria-hidden="true" />
              <div className="event-conflict-copy">
                Termin wurde neu gespeichert. Deine Änderungen werden nicht gespeichert, weil die zuerst gespeicherte Version gilt.{" "}
                {onSaveAsNew && <button type="button" onClick={() => onSaveAsNew({ title, date, endDate: endDate || null, startTime: showTime ? startTime : undefined, endTime: showTime ? endTime : undefined, courseId, type, description, attachments })}>Als neuen Eintrag speichern</button>}
              </div>
              <button type="button" onClick={onDismissConflict} aria-label="Meldung schließen" className="event-conflict-close" title="Meldung schließen">
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          )}

          <div className="event-field">
            <label htmlFor="event-title" className="event-label">Titel</label>
            <input
              id="event-title"
              type="text"
              required
              autoFocus={!event}
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="Titel"
              className="event-title-input"
            />
          </div>

          <div className="event-grid-2 event-modal-dates">
            <div className="event-field">
              <label htmlFor="event-start-date" className="event-label">Datum</label>
              <input
                id="event-start-date"
                type="date"
                required
                value={date}
                onChange={e => handleStartDateChange(e.target.value)}
              />
            </div>
            <div className="event-field">
              <label htmlFor="event-end-date" className="event-label">Enddatum</label>
              <input
                id="event-end-date"
                type="date"
                value={endDate}
                min={date}
                onChange={e => setEndDate(e.target.value)}
              />
            </div>
          </div>

          <div className="event-field">
            <div className="event-time-mode" role="group" aria-label="Uhrzeit">
              <button
                type="button"
                aria-pressed={!showTime}
                className={!showTime ? 'is-active' : ''}
                onClick={() => setShowTime(false)}
              >
                Ganztägig
              </button>
              <button
                type="button"
                aria-pressed={showTime}
                className={showTime ? 'is-active' : ''}
                onClick={() => {
                  if (!startTime) setStartTime('08:00');
                  setShowTime(true);
                }}
              >
                Mit Uhrzeit
              </button>
            </div>
            {showTime && (
              <div className="event-time-fields">
                <div className="event-field">
                  <label htmlFor="event-start-time" className="event-label">Von</label>
                  <input
                    id="event-start-time"
                    type="time"
                    value={startTime}
                    onChange={e => setStartTime(e.target.value)}
                  />
                </div>
                <div className="event-field">
                  <label htmlFor="event-end-time" className="event-label">Bis</label>
                  <input
                    id="event-end-time"
                    type="time"
                    value={endTime}
                    onChange={e => setEndTime(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="event-grid-2 event-modal-assignment">
            <div className="event-field">
              <label htmlFor="event-type" className="event-label">Typ</label>
              <div className="event-select">
                <select
                  id="event-type"
                  value={type}
                  onChange={e => {
                    const nextType = e.target.value;
                    setType(nextType);
                    const nextCategory = categories.find(category => category.id === nextType);
                    if (nextCategory?.isPrivate) setCourseId(`PRIVATE:${nextCategory.id}`);
                  }}
                >
                  {categories.map(c => {
                    if (c.locked && !isAdmin) return null;
                    return (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    );
                  })}
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </div>
            </div>
            <div className="event-field">
              <label htmlFor="event-course" className="event-label">Kurs</label>
              <div className="event-select">
                <select
                  id="event-course"
                  value={isPrivateCategory ? `PRIVATE:${privateCategory.id}` : courseId}
                  onChange={e => setCourseId(e.target.value)}
                  disabled={isPrivateCategory}
                >
                  {isPrivateCategory ? (
                    <option value={`PRIVATE:${privateCategory.id}`}>{privateCategory.name}</option>
                  ) : <>
                    <option value="ALLGEMEIN">Allgemein</option>
                    {availableCourses.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.teacher})
                      </option>
                    ))}
                  </>}
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </div>
            </div>
          </div>

          <div className="event-field">
            <label htmlFor="event-description" className="event-label">Notizen</label>
            <textarea
              id="event-description"
              value={description}
              onChange={e => setDescription(e.target.value)}
              rows={3}
              placeholder="Beschreibung"
            />
          </div>

          <div className="event-field">
            <span className="event-label">Dateien</span>
            <div className="event-upload-row">
              <label
                htmlFor={fileInputId}
                className={`event-upload-zone ${isDraggingFiles ? 'is-dragging' : ''}`}
                onDragOver={e => {
                  e.preventDefault();
                  setIsDraggingFiles(true);
                }}
                onDragLeave={() => setIsDraggingFiles(false)}
                onDrop={handleFileDrop}
              >
                <input
                  id={fileInputId}
                  type="file"
                  multiple
                  onChange={handleFileUpload}
                  className="event-file-input"
                />
                <Paperclip size={15} aria-hidden="true" />
                <span>Datei anhängen</span>
              </label>
              <span className="event-field-hint">Max. 10 MB</span>
            </div>
            {attachments.length > 0 && (
              <div className="event-attachment-list">
                {attachments.map(att => (
                  <div key={att.id} className="event-attachment-item">
                    <button
                      type="button"
                      className="event-attachment-name"
                      onClick={() => downloadAttachment(att)}
                      title={att.filename}
                    >
                      <span>{att.filename}</span>
                    </button>
                    <button
                      type="button"
                      className="event-attachment-remove"
                      onClick={() => removeAttachment(att.id)}
                      aria-label={`Anhang ${att.filename} entfernen`}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="event-modal-actions">
            {onDelete ? (
              <button
                type="button"
                onClick={() => {
                  if (showDeleteConfirm) {
                    onDelete();
                  } else {
                    setShowDeleteConfirm(true);
                  }
                }}
                className={`event-modal-delete ${showDeleteConfirm ? 'is-confirming' : ''}`}
              >
                {showDeleteConfirm ? 'Wirklich löschen?' : 'Löschen'}
              </button>
            ) : <span className="event-modal-action-spacer" />}

            <div className="event-modal-action-group">
              <button
                type="button"
                onClick={event ? () => setIsViewMode(true) : onClose}
                className="event-modal-secondary"
              >
                Abbrechen
              </button>
              <button type="submit" className="event-modal-primary">
                Speichern
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
