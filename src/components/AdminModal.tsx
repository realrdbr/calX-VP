import React, { useState, useEffect, useRef, type FormEvent } from 'react';
import {
  adminElevate,
  adminFetchUsers,
  adminUpdateUserStatus,
  adminUpdateUserFeatures,
  adminResetUserPin,
  adminSetUserPin,
  adminAddUser,
  adminDeleteUser,
  fetchCategories,
  saveCategory,
  deleteCategory,
  reorderCourses,
  fetchCourses,
  saveCourse,
  deleteCourse,
} from '../lib/api';
import { USER_FEATURE_KEYS, USER_FEATURE_LABELS, type EventCategory, type UserPreferences, type Course, type UserFeatureKey, type UserFeatures } from '../types';
import { defaultClientFeatures, normalizeUserFeatures } from '../lib/userFeatures';
import { VERTRETUNGSPLAN_ENABLED } from '../lib/externalLinks';
import {
  X,
  Search,
  KeyRound,
  Check,
  Trash2,
  Plus,
  GripVertical,
  ArrowLeft,
  ArrowRight,
  Layers,
  Lock,
  Unlock,
  User,
  Palette,
  Eye,
  EyeOff,
  LogOut,
  ShieldAlert,
  ChevronDown,
} from 'lucide-react';
import PageLegalFooter from './PageLegalFooter';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  display?: 'modal' | 'page';
  isAdminMode?: boolean;
  username: string;
  preferences: UserPreferences;
  onAdminModeEnabled?: (expiresAt: number) => void;
  onAdminModeExit?: () => void | Promise<void>;
}

type AdminUser = {
  username: string;
  status: 'ACTIVE' | 'READ_ONLY' | 'BLOCKED' | 'ADMIN' | 'VP_ONLY';
  isAdmin?: boolean;
  vpOnly?: boolean;
  features?: Partial<UserFeatures> | null;
};

type UserStatus = 'ACTIVE' | 'READ_ONLY' | 'BLOCKED';
type UserStatusFilter = 'all' | UserStatus;
type AdminTab = 'users' | 'categories' | 'courses';
type Toast = { kind: 'success' | 'error'; message: string };

export default function AdminModal({
  isOpen,
  onClose,
  display = 'modal',
  isAdminMode = false,
  username,
  preferences,
  onAdminModeEnabled,
  onAdminModeExit,
}: Props) {
  const [activeTab, setActiveTab] = useState<AdminTab>('users');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [categories, setCategories] = useState<EventCategory[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);

  const [adminPassword, setAdminPassword] = useState('');
  const [adminToken, setAdminToken] = useState('');
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | null>(null);

  const isDark = preferences.darkMode;
  const isPage = display === 'page';
  const accent = preferences.accentColor;

  // User management
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [newUserName, setNewUserName] = useState('');
  const [newUserPin, setNewUserPin] = useState('');
  const [newUserClass, setNewUserClass] = useState('11');
  const [newUserStatus, setNewUserStatus] = useState<UserStatus>('ACTIVE');
  const [newUserFeatures, setNewUserFeatures] = useState<UserFeatures>(() => defaultClientFeatures());
  const [newFeaturesOpen, setNewFeaturesOpen] = useState(false);
  const [expandedFeatures, setExpandedFeatures] = useState<Record<string, boolean>>({});
  const [featureSaving, setFeatureSaving] = useState<Record<string, boolean>>({});
  const [pinEdits, setPinEdits] = useState<Record<string, string>>({});
  const [userQuery, setUserQuery] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<UserStatusFilter>('all');

  // Category management
  const [newCatName, setNewCatName] = useState('');
  const [newCatColor, setNewCatColor] = useState('#0f766e');
  const [deletedCategoryIds, setDeletedCategoryIds] = useState<string[]>([]);
  const [newCategoryIds, setNewCategoryIds] = useState<string[]>([]);
  const [categoryDirty, setCategoryDirty] = useState(false);
  const [categorySaving, setCategorySaving] = useState(false);

  // Course management
  const [newCourseName, setNewCourseName] = useState('');
  const [newCourseTeacher, setNewCourseTeacher] = useState('');
  const [newCourseType, setNewCourseType] = useState<'LK' | 'GK' | 'AG'>('GK');

  // Drag and Drop state
  const [draggedCourseId, setDraggedCourseId] = useState<string | null>(null);
  const [dragOverCourseId, setDragOverCourseId] = useState<string | null>(null);
  const [dragOverSection, setDragOverSection] = useState<'LK' | 'GK' | 'AG' | null>(null);

  const knownTeacherAbbreviations = new Set(courses.map(course => course.teacher.trim().toLocaleLowerCase('de')).filter(Boolean));
  const isNewUserTeacher = knownTeacherAbbreviations.has(newUserName.trim().toLocaleLowerCase('de'));

  const lks = courses.filter(c => c.type === 'LK');
  const gks = courses.filter(c => c.type === 'GK');
  const ags = courses.filter(c => c.type === 'AG');

  const showToast = (kind: Toast['kind'], message: string) => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    setToast({ kind, message });
    toastTimer.current = window.setTimeout(() => {
      setToast(null);
      toastTimer.current = null;
    }, 4800);
  };

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

  useEffect(() => {
    if (isOpen && isAuthenticated) {
      loadData(adminToken);
    }
  }, [isOpen, isAuthenticated, adminToken]);

  useEffect(() => {
    if (isOpen && isAdminMode && !isAuthenticated) setIsAuthenticated(true);
  }, [isOpen, isAdminMode, isAuthenticated]);

  useEffect(() => {
    if (!isOpen) {
      setAdminPassword('');
      setAdminToken('');
      setIsAuthenticated(false);
      setAuthError('');
      setAuthBusy(false);
      setShowPassword(false);
      setToast(null);
      setActiveTab('users');
      setSelectedUsers([]);
      setUserQuery('');
      setUserStatusFilter('all');
      setNewUserFeatures(defaultClientFeatures());
      setNewFeaturesOpen(false);
      setExpandedFeatures({});
      setFeatureSaving({});
    }
  }, [isOpen]);

  const handleClose = () => {
    setAdminPassword('');
    setAdminToken('');
    setIsAuthenticated(false);
    setAuthError('');
    setAuthBusy(false);
    setShowPassword(false);
    setToast(null);
    setActiveTab('users');
    setSelectedUsers([]);
    setUserQuery('');
    setUserStatusFilter('all');
    setNewUserFeatures(defaultClientFeatures());
    setNewFeaturesOpen(false);
    setExpandedFeatures({});
    setFeatureSaving({});
    onClose();
  };

  const isAdminElevationError = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error || '');
    return /Admin-Elevation|Adminbereich|abgelaufen|entsperrt/i.test(message);
  };

  const handleAdminRequestError = (error: unknown) => {
    if (!isAdminElevationError(error)) return false;
    setAdminPassword('');
    setAdminToken('');
    setIsAuthenticated(false);
    setShowPassword(false);
    setAuthError('Adminbereich abgelaufen. Bitte erneut verifizieren.');
    return true;
  };

  const loadData = async (token = adminToken) => {
    try {
      const fetchedUsers = await adminFetchUsers(token);
      setUsers(fetchedUsers);
      const fetchedCats = await fetchCategories();
      setCategories(fetchedCats.filter((category: EventCategory) => !category.isPrivate));
      setDeletedCategoryIds([]);
      setNewCategoryIds([]);
      setCategoryDirty(false);
      const fetchedCourses = await fetchCourses();
      setCourses(fetchedCourses);
    } catch (err) {
      if (!handleAdminRequestError(err)) {
        showToast('error', err instanceof Error ? err.message : 'Admin-Daten konnten nicht geladen werden.');
      }
    }
  };

  const handleAuth = async (e: FormEvent) => {
    e.preventDefault();
    if (authBusy) return;
    setAuthBusy(true);
    setAuthError('');
    try {
      const elevated = await adminElevate(adminPassword);
      const token = elevated.adminToken;
      setAdminToken(token);
      setIsAuthenticated(true);
      onAdminModeEnabled?.(elevated.expiresAt);
      window.dispatchEvent(new CustomEvent('calle-admin-mode-change', { detail: { active: true, expiresAt: elevated.expiresAt } }));
      setAuthError('');
      await loadData(token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Fehler bei der Admin-Anmeldung.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleAddUser = async () => {
    if (!newUserName.trim()) return;
    if (!adminToken) {
      setAuthError('Bitte verifiziere den Adminbereich erneut.');
      setIsAuthenticated(false);
      return;
    }
    try {
      const trimmed = newUserName.trim();
      await adminAddUser(trimmed, newUserPin.trim() || undefined, adminToken, newUserStatus, newUserClass.trim() || '11', newUserFeatures);
      const fetchedUsers = await adminFetchUsers(adminToken);
      setUsers(fetchedUsers);
      setNewUserName('');
      setNewUserPin('');
      setNewUserClass('11');
      setNewUserStatus('ACTIVE');
      setNewUserFeatures(defaultClientFeatures());
      setNewFeaturesOpen(false);
    } catch (e: any) {
      if (!handleAdminRequestError(e)) showToast('error', e?.message || 'Fehler beim Erstellen');
    }
  };

  const handleDeleteUser = async (uname: string) => {
    if (!confirm(`Benutzer ${uname} wirklich löschen?`)) return;
    try {
      await adminDeleteUser(uname, adminToken);
      setUsers(prev => prev.filter(u => u.username !== uname));
      setSelectedUsers(prev => prev.filter(name => name !== uname));
      showToast('success', `Benutzer ${uname} wurde gelöscht.`);
    } catch (e: any) {
      if (!handleAdminRequestError(e)) showToast('error', e?.message || 'Fehler beim Löschen');
    }
  };

  const handleSelectUser = (uname: string) => {
    setSelectedUsers(prev =>
      prev.includes(uname) ? prev.filter(u => u !== uname) : [...prev, uname]
    );
  };

  const handleBulkUpdateStatus = async (status: UserStatus) => {
    if (!selectedUsers.length) return;
    try {
      for (const uname of selectedUsers) {
        await adminUpdateUserStatus(uname, status, adminToken);
      }
      setUsers(prev => prev.map(u => selectedUsers.includes(u.username) ? { ...u, status, vpOnly: false } : u));
      setSelectedUsers([]);
      showToast('success', `${selectedUsers.length} Benutzer aktualisiert.`);
    } catch (err) {
      if (!handleAdminRequestError(err)) showToast('error', err instanceof Error ? err.message : 'Fehler beim Speichern');
    }
  };

  const handleUpdateStatus = async (uname: string, status: UserStatus) => {
    const pin = pinEdits[uname] || '';
    if (pin && !/^\d{4}$/.test(pin)) {
      showToast('error', 'Wenn du eine Start-PIN vorgibst, muss sie aus genau vier Ziffern bestehen. Lass das Feld leer, damit der Benutzer selbst eine PIN festlegt.');
      return;
    }
    try {
      await adminUpdateUserStatus(uname, status, adminToken, pin || undefined);
      const fetchedUsers = await adminFetchUsers(adminToken);
      setUsers(fetchedUsers);
      if (pin) setPinEdits(prev => ({ ...prev, [uname]: '' }));
    } catch (err) {
      if (!handleAdminRequestError(err)) showToast('error', err instanceof Error ? err.message : 'Fehler beim Speichern');
    }
  };

  const featuresOf = (user: AdminUser): UserFeatures => {
    if (user.isAdmin || user.status === 'ADMIN') {
      return { vp: true, calendar: true, notify: true, notes: true, converter: true };
    }
    const legacyVpOnly = Boolean(user.vpOnly || user.status === 'VP_ONLY');
    return normalizeUserFeatures(user.features, defaultClientFeatures({ vpOnly: legacyVpOnly }));
  };

  const isFeatureUnavailable = (feature: UserFeatureKey): boolean => (
    !VERTRETUNGSPLAN_ENABLED && (feature === 'vp' || feature === 'notify')
  );

  const countEnabledFeatures = (features: UserFeatures): number => USER_FEATURE_KEYS.filter(key => features[key]).length;

  const handleToggleUserFeature = async (user: AdminUser, feature: UserFeatureKey) => {
    if (featureSaving[user.username] || isFeatureUnavailable(feature)) return;
    const features = featuresOf(user);
    const nextValue = !features[feature];
    setFeatureSaving(prev => ({ ...prev, [user.username]: true }));
    try {
      const result = await adminUpdateUserFeatures(user.username, { [feature]: nextValue }, adminToken);
      const saved = normalizeUserFeatures(result.features, { ...features, [feature]: nextValue });
      setUsers(prev => prev.map(item => item.username === user.username ? {
        ...item,
        features: saved,
        ...(result.status ? { status: result.status } : {}),
        ...(typeof result.vpOnly === 'boolean' ? { vpOnly: result.vpOnly } : {}),
      } : item));
      showToast('success', `${USER_FEATURE_LABELS[feature]} für ${user.username} ${saved[feature] ? 'aktiviert' : 'deaktiviert'}.`);
    } catch (error) {
      if (!handleAdminRequestError(error)) {
        showToast('error', error instanceof Error ? error.message : 'Feature konnte nicht geändert werden.');
      }
    } finally {
      setFeatureSaving(prev => {
        const next = { ...prev };
        delete next[user.username];
        return next;
      });
    }
  };

  const handleResetPin = async (uname: string) => {
    if (!confirm(`PIN von ${uname} wirklich zurücksetzen?\n\nDas wird nicht empfohlen. Die bisherige PIN wird gelöscht und bestehende Sitzungen werden beendet. Bei der nächsten Anmeldung muss die Person direkt eine neue PIN festlegen.\n\nPrüfe vorher die Identität der Person.\n\nPIN trotzdem zurücksetzen?`)) return;
    try {
      await adminResetUserPin(uname, adminToken);
      showToast('success', `Die PIN für ${uname} wurde zurückgesetzt. Bestehende Sitzungen wurden beendet.`);
    } catch (err) {
      if (!handleAdminRequestError(err)) showToast('error', err instanceof Error ? err.message : 'Fehler beim Zurücksetzen.');
    }
  };

  const handleSetUserPin = async (uname: string) => {
    const pin = pinEdits[uname] || '';
    if (!/^\d{4}$/.test(pin)) {
      showToast('error', 'Die neue PIN muss exakt vier Ziffern enthalten.');
      return;
    }
    try {
      await adminSetUserPin(uname, pin, adminToken);
      setPinEdits(prev => ({ ...prev, [uname]: '' }));
      showToast('success', `Neue Start-PIN für ${uname} wurde gesetzt. Der Benutzer muss sie beim nächsten Login ändern.`);
    } catch (err: any) {
      if (!handleAdminRequestError(err)) showToast('error', err?.message || 'Fehler beim Setzen der PIN.');
    }
  };

  // Category management
  const handleAddCategory = () => {
    if (!newCatName.trim()) return;
    const id = newCatName.trim().toUpperCase().replace(/\s+/g, '_');
    if (categories.some(category => category.id === id)) {
      showToast('error', 'Eine Kategorie mit diesem Namen existiert bereits.');
      return;
    }
    setCategories(prev => [...prev, { id, name: newCatName.trim(), color: newCatColor, sort_order: prev.length, locked: false }]);
    setNewCategoryIds(prev => [...prev, id]);
    setNewCatName('');
    setCategoryDirty(true);
  };

  const handleUpdateCategory = (id: string, name: string, color: string, locked = false) => {
    setCategories(prev => prev.map(category => category.id === id ? { ...category, name, color, locked } : category));
    setCategoryDirty(true);
  };

  const handleDeleteCategory = (id: string) => {
    if (!confirm('Kategorie wirklich löschen?')) return;
    setCategories(prev => prev.filter(category => category.id !== id));
    if (newCategoryIds.includes(id)) {
      setNewCategoryIds(prev => prev.filter(categoryId => categoryId !== id));
    } else {
      setDeletedCategoryIds(prev => prev.includes(id) ? prev : [...prev, id]);
    }
    setCategoryDirty(true);
  };

  const handleSaveCategories = async () => {
    if (!categoryDirty || categorySaving) return;
    setCategorySaving(true);
    try {
      const saved = await Promise.all(categories.map(category => saveCategory(category, adminToken)));
      await Promise.all(deletedCategoryIds.map(id => deleteCategory(id, adminToken)));
      setCategories(saved);
      setDeletedCategoryIds([]);
      setNewCategoryIds([]);
      setCategoryDirty(false);
      showToast('success', 'Kategorien wurden gespeichert.');
    } catch (error) {
      if (!handleAdminRequestError(error)) {
        showToast('error', error instanceof Error ? error.message : 'Änderungen konnten nicht gespeichert werden.');
      }
    } finally {
      setCategorySaving(false);
    }
  };

  const handleAddCourse = async () => {
    if (!newCourseName.trim() || !newCourseTeacher.trim()) return;
    const cleanName = newCourseName.trim();
    const id = cleanName.replace(/\s+/g, '_');
    const newCourse: Course = { id, name: cleanName, teacher: newCourseTeacher.trim(), type: newCourseType };
    try {
      await saveCourse(newCourse, adminToken);
      const fetchedCourses = await fetchCourses();
      setCourses(fetchedCourses);
      setNewCourseName('');
      setNewCourseTeacher('');
      showToast('success', `Kurs ${cleanName} wurde angelegt.`);
    } catch (e: any) {
      if (!handleAdminRequestError(e)) showToast('error', e?.message || 'Fehler beim Speichern');
    }
  };

  const handleUpdateCourse = async (id: string, name: string, teacher: string, type: 'LK' | 'GK' | 'AG') => {
    try {
      const updated: Course = { id, name, teacher, type };
      setCourses(prev => prev.map(c => c.id === id ? updated : c));
      await saveCourse(updated, adminToken);
    } catch (e: any) {
      if (!handleAdminRequestError(e)) showToast('error', e?.message || 'Fehler beim Speichern');
    }
  };

  const handleDeleteCourse = async (id: string) => {
    if (!confirm('Kurs wirklich löschen?')) return;
    try {
      await deleteCourse(id, adminToken);
      setCourses(prev => prev.filter(c => c.id !== id));
      showToast('success', 'Kurs wurde gelöscht.');
    } catch (e: any) {
      if (!handleAdminRequestError(e)) showToast('error', e?.message || 'Fehler beim Löschen');
    }
  };

  // Drag & Drop handlers
  const handleDragStart = (e: React.DragEvent, id: string) => {
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'move';
    setDraggedCourseId(id);
  };

  const handleDragEnd = () => {
    setDraggedCourseId(null);
    setDragOverCourseId(null);
    setDragOverSection(null);
  };

  const handleDragOverCard = (e: React.DragEvent, targetId: string, section: 'LK' | 'GK' | 'AG') => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverCourseId !== targetId) {
      setDragOverCourseId(targetId);
    }
    if (dragOverSection !== section) {
      setDragOverSection(section);
    }
  };

  const handleDragOverSection = (e: React.DragEvent, section: 'LK' | 'GK' | 'AG') => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverSection !== section) {
      setDragOverSection(section);
    }
  };

  const handleDropOnCard = async (e: React.DragEvent, targetCourse: Course) => {
    e.preventDefault();
    e.stopPropagation();
    const sourceId = e.dataTransfer.getData('text/plain') || draggedCourseId;
    if (!sourceId || sourceId === targetCourse.id) {
      handleDragEnd();
      return;
    }

    const sourceCourse = courses.find(c => c.id === sourceId);
    if (!sourceCourse) {
      handleDragEnd();
      return;
    }

    const updatedSource = { ...sourceCourse, type: targetCourse.type };
    const otherCourses = courses.filter(c => c.id !== sourceId);
    const targetIdx = otherCourses.findIndex(c => c.id === targetCourse.id);
    const newCourses = [...otherCourses];
    if (targetIdx !== -1) {
      newCourses.splice(targetIdx, 0, updatedSource);
    } else {
      newCourses.push(updatedSource);
    }

    setCourses(newCourses);
    handleDragEnd();

    try {
      if (sourceCourse.type !== targetCourse.type) {
        await saveCourse(updatedSource, adminToken);
      }
      await reorderCourses(newCourses.map(c => c.id), adminToken);
    } catch (err) {
      if (!handleAdminRequestError(err)) {
        console.error('Failed to save reordered courses', err);
        showToast('error', 'Reihenfolge konnte nicht gespeichert werden.');
      }
    }
  };

  const handleDropOnSection = async (e: React.DragEvent, targetSection: 'LK' | 'GK' | 'AG') => {
    e.preventDefault();
    const sourceId = e.dataTransfer.getData('text/plain') || draggedCourseId;
    if (!sourceId) {
      handleDragEnd();
      return;
    }

    const sourceCourse = courses.find(c => c.id === sourceId);
    if (!sourceCourse) {
      handleDragEnd();
      return;
    }

    if (sourceCourse.type === targetSection) {
      handleDragEnd();
      return;
    }

    const updatedSource = { ...sourceCourse, type: targetSection };
    const otherCourses = courses.filter(c => c.id !== sourceId);

    // Find last index of targetSection in otherCourses
    let lastSectionIdx = -1;
    for (let i = otherCourses.length - 1; i >= 0; i--) {
      if (otherCourses[i].type === targetSection) {
        lastSectionIdx = i;
        break;
      }
    }

    const newCourses = [...otherCourses];
    if (lastSectionIdx !== -1) {
      newCourses.splice(lastSectionIdx + 1, 0, updatedSource);
    } else {
      newCourses.push(updatedSource);
    }

    setCourses(newCourses);
    handleDragEnd();

    try {
      await saveCourse(updatedSource, adminToken);
      await reorderCourses(newCourses.map(c => c.id), adminToken);
    } catch (err) {
      if (!handleAdminRequestError(err)) {
        console.error('Failed to save reordered courses', err);
        showToast('error', 'Reihenfolge konnte nicht gespeichert werden.');
      }
    }
  };

  const handleMoveWithinSection = async (courseId: string, direction: 'left' | 'right') => {
    const course = courses.find(c => c.id === courseId);
    if (!course) return;

    const sectionCourses = courses.filter(c => c.type === course.type);
    const secIdx = sectionCourses.findIndex(c => c.id === courseId);
    if (secIdx === -1) return;
    if (direction === 'left' && secIdx === 0) return;
    if (direction === 'right' && secIdx === sectionCourses.length - 1) return;

    const targetSecIdx = direction === 'left' ? secIdx - 1 : secIdx + 1;
    const targetCourse = sectionCourses[targetSecIdx];

    const mainIdx1 = courses.findIndex(c => c.id === course.id);
    const mainIdx2 = courses.findIndex(c => c.id === targetCourse.id);
    if (mainIdx1 === -1 || mainIdx2 === -1) return;

    const newCourses = [...courses];
    [newCourses[mainIdx1], newCourses[mainIdx2]] = [newCourses[mainIdx2], newCourses[mainIdx1]];

    setCourses(newCourses);
    try {
      await reorderCourses(newCourses.map(c => c.id), adminToken);
    } catch (err) {
      if (!handleAdminRequestError(err)) {
        console.error('Failed to save order', err);
        showToast('error', 'Reihenfolge konnte nicht gespeichert werden.');
      }
    }
  };

  const handleChangeCourseType = async (courseId: string, newType: 'LK' | 'GK' | 'AG') => {
    const course = courses.find(c => c.id === courseId);
    if (!course || course.type === newType) return;

    const updated = { ...course, type: newType };
    const otherCourses = courses.filter(c => c.id !== courseId);

    let insertIdx = otherCourses.length;
    for (let i = otherCourses.length - 1; i >= 0; i--) {
      if (otherCourses[i].type === newType) {
        insertIdx = i + 1;
        break;
      }
    }
    const newCourses = [...otherCourses];
    newCourses.splice(insertIdx, 0, updated);

    setCourses(newCourses);
    try {
      await saveCourse(updated, adminToken);
      await reorderCourses(newCourses.map(c => c.id), adminToken);
    } catch (err) {
      if (!handleAdminRequestError(err)) {
        console.error('Failed to save course', err);
        showToast('error', 'Kurs konnte nicht verschoben werden.');
      }
    }
  };

  if (!isOpen) return null;

  const rootStyle = {
    '--cal-pink': accent,
    '--cal-edge': accent,
  } as React.CSSProperties;

  if (!isAuthenticated) {
    return (
      <div
        className={`calle-admin-page is-auth${isPage ? ' is-page' : ' is-modal'}`}
        data-theme={isDark ? 'dark' : 'light'}
        style={rootStyle}
      >
        <div className="calle-admin-auth-glow" aria-hidden="true" />
        <section className="calle-admin-auth-card" aria-labelledby="calle-admin-auth-title">
          <button type="button" className="calle-admin-auth-back" onClick={handleClose}>
            <ArrowLeft aria-hidden="true" />
            {isPage ? 'Zurück' : 'Schließen'}
          </button>
          <h1 id="calle-admin-auth-title">Admin-Menü</h1>
          <form className="calle-admin-auth-form" onSubmit={handleAuth}>
            <div className="calle-admin-password">
              <Lock aria-hidden="true" />
              <input
                id="calle-admin-password"
                type={showPassword ? 'text' : 'password'}
                value={adminPassword}
                onChange={e => setAdminPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="Admin-Passwort"
                aria-label="Admin-Passwort"
                autoFocus
              />
              <button
                type="button"
                className="calle-admin-password-toggle"
                onClick={() => setShowPassword(value => !value)}
                aria-label={showPassword ? 'Passwort ausblenden' : 'Passwort anzeigen'}
                title={showPassword ? 'Passwort ausblenden' : 'Passwort anzeigen'}
              >
                {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              </button>
            </div>
            {authError && (
              <p className="calle-admin-auth-error" role="alert">
                <ShieldAlert aria-hidden="true" />
                <span>{authError}</span>
              </p>
            )}
            <button
              type="submit"
              className="calle-admin-primary calle-admin-auth-submit"
              disabled={authBusy || !adminPassword}
            >
              {authBusy ? 'Wird geprüft …' : 'Anmelden'}
              {!authBusy && <ArrowRight aria-hidden="true" />}
            </button>
          </form>
          <PageLegalFooter themeMode={isDark ? 'dark' : 'light'} className="mobile-only calle-admin-auth-footer" />
        </section>
      </div>
    );
  }

  const statusOf = (user: AdminUser): 'ADMIN' | UserStatus => {
    if (user.isAdmin || user.status === 'ADMIN') return 'ADMIN';
    if (user.status === 'BLOCKED') return 'BLOCKED';
    if (user.status === 'READ_ONLY') return 'READ_ONLY';
    return 'ACTIVE';
  };
  const statusLabel = (status: 'ADMIN' | UserStatus) => (
    status === 'ADMIN' ? 'Admin'
      : status === 'BLOCKED' ? 'Gesperrt'
        : status === 'READ_ONLY' ? 'Nur Lesen'
          : 'Aktiv'
  );
  const statusCounts = users.reduce<Record<string, number>>((acc, user) => {
    const key = statusOf(user);
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  const normalizedQuery = userQuery.trim().toLocaleLowerCase('de');
  const filteredUsers = users.filter(user => {
    if (userStatusFilter !== 'all' && statusOf(user) !== userStatusFilter) return false;
    if (normalizedQuery && !user.username.toLocaleLowerCase('de').includes(normalizedQuery)) return false;
    return true;
  });
  const filteredMutableUsers = filteredUsers.filter(user => statusOf(user) !== 'ADMIN');
  const allFilteredSelected = filteredMutableUsers.length > 0
    && filteredMutableUsers.every(user => selectedUsers.includes(user.username));

  const handleSelectAllUsers = () => {
    if (allFilteredSelected) {
      setSelectedUsers(prev => prev.filter(name => !filteredMutableUsers.some(user => user.username === name)));
    } else {
      setSelectedUsers(prev => [...new Set([...prev, ...filteredMutableUsers.map(user => user.username)])]);
    }
  };

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'users', label: 'Benutzer', icon: <User /> },
    { id: 'categories', label: 'Kategorien', icon: <Palette /> },
    { id: 'courses', label: 'Kurse', icon: <Layers /> },
  ];
  const statusFilters: Array<{ id: UserStatusFilter; label: string; count: number }> = [
    { id: 'all', label: 'Alle', count: users.length },
    { id: 'ACTIVE', label: 'Aktiv', count: statusCounts.ACTIVE || 0 },
    { id: 'READ_ONLY', label: 'Nur Lesen', count: statusCounts.READ_ONLY || 0 },
    { id: 'BLOCKED', label: 'Gesperrt', count: statusCounts.BLOCKED || 0 },
  ];

  return (
    <div
      className={`calle-admin-page${isPage ? ' is-page' : ' is-modal'}`}
      data-theme={isDark ? 'dark' : 'light'}
      style={rootStyle}
    >
      <div className={`calle-admin-wrap${isPage ? '' : ' is-modal-panel'}`}>
        <header className="calle-admin-topbar">
          <div className="calle-admin-brand">
            <h1>Admin-Menü</h1>
          </div>
          <div className="calle-admin-topbar-actions">
            {isAdminMode && onAdminModeExit && (
              <button type="button" className="calle-admin-btn is-danger-soft" onClick={() => void onAdminModeExit()} title="Admin-Modus beenden" aria-label="Admin-Modus beenden">
                <LogOut aria-hidden="true" />
                Beenden
              </button>
            )}
            <button type="button" className="calle-admin-btn" onClick={handleClose} aria-label={isPage ? 'Zurück' : 'Schließen'} title={isPage ? 'Zurück' : 'Schließen'}>
              {isPage ? (
                <>
                  <ArrowLeft aria-hidden="true" />
                  Zurück
                </>
              ) : <X aria-hidden="true" />}
            </button>
          </div>
        </header>

        <div className="calle-admin-layout">
          <aside className="calle-admin-nav" aria-label="Admin-Bereiche">
            <div className="calle-admin-nav-card">
              {tabs.map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  className={`calle-admin-tab${activeTab === tab.id ? ' is-active' : ''}`}
                  aria-current={activeTab === tab.id ? 'page' : undefined}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <span className="calle-admin-tab-icon" aria-hidden="true">{tab.icon}</span>
                  <span className="calle-admin-tab-text">
                    <strong>{tab.label}</strong>
                  </span>
                </button>
              ))}
            </div>
          </aside>

          <section className="calle-admin-content">
            {toast && (
              <div className={`calle-admin-toast is-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
                {toast.kind === 'error' ? <ShieldAlert aria-hidden="true" /> : <Check aria-hidden="true" />}
                <span>{toast.message}</span>
                <button type="button" onClick={() => setToast(null)} aria-label="Hinweis schließen">
                  <X aria-hidden="true" />
                </button>
              </div>
            )}

            {activeTab === 'users' && (
              <div className="calle-admin-panel" role="tabpanel" aria-label="Benutzer">
                <div className="calle-admin-card">
                  <div className="calle-admin-stats" role="group" aria-label="Benutzer nach Status filtern">
                    {statusFilters.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        className={`calle-admin-stat is-${item.id.toLowerCase()}${userStatusFilter === item.id ? ' is-selected' : ''}`}
                        aria-pressed={userStatusFilter === item.id}
                        onClick={() => setUserStatusFilter(item.id)}
                      >
                        <strong>{item.count}</strong>
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <form
                  className="calle-admin-card calle-admin-add"
                  onSubmit={event => { event.preventDefault(); void handleAddUser(); }}
                >
                  <div className="calle-admin-add-head">
                    <h3>Neuer Benutzer</h3>
                  </div>
                  <div className="calle-admin-form-grid">
                    <label className="calle-admin-field">
                      <span>Benutzername</span>
                      <input
                        className="calle-admin-input"
                        type="text"
                        value={newUserName}
                        onChange={e => setNewUserName(e.target.value.slice(0, 64))}
                        placeholder="z. B. max.mustermann"
                        autoComplete="off"
                      />
                      {isNewUserTeacher && (
                        <em className="calle-admin-hint is-info" role="status">Lehreraccount</em>
                      )}
                    </label>
                    <label className="calle-admin-field">
                      <span>Klasse</span>
                      <input
                        className="calle-admin-input"
                        type="text"
                        value={newUserClass}
                        onChange={e => setNewUserClass(e.target.value.slice(0, 64))}
                        placeholder="z. B. 11"
                      />
                    </label>
                    <label className="calle-admin-field">
                      <span>Start-PIN</span>
                      <input
                        className="calle-admin-input"
                        type="password"
                        value={newUserPin}
                        onChange={e => setNewUserPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                        placeholder="4 Ziffern"
                        inputMode="numeric"
                        pattern="[0-9]{4}"
                        maxLength={4}
                        autoComplete="new-password"
                      />
                    </label>
                    <label className="calle-admin-field">
                      <span>Status</span>
                      <select
                        className="calle-admin-select"
                        value={newUserStatus}
                        onChange={e => setNewUserStatus(e.target.value as UserStatus)}
                      >
                        <option value="ACTIVE">Aktiv</option>
                        <option value="READ_ONLY">Nur Lesen</option>
                        <option value="BLOCKED">Gesperrt</option>
                      </select>
                    </label>
                    <button
                      type="submit"
                      className="calle-admin-primary calle-admin-add-submit"
                      disabled={!newUserName.trim() || (isNewUserTeacher && newUserPin.length !== 4)}
                    >
                      <Plus aria-hidden="true" />
                      Hinzufügen
                    </button>
                  </div>
                  <div className="calle-admin-add-features">
                    <button
                      type="button"
                      className="calle-admin-features-toggle"
                      aria-expanded={newFeaturesOpen}
                      onClick={() => setNewFeaturesOpen(value => !value)}
                    >
                      <span>Features</span>
                      <small>{countEnabledFeatures(newUserFeatures)}/5 aktiv</small>
                      <ChevronDown aria-hidden="true" />
                    </button>
                    {newFeaturesOpen && (
                      <div className="calle-admin-features-panel">
                        <div className="calle-admin-features-list" role="group" aria-label="Features für neuen Benutzer">
                          {USER_FEATURE_KEYS.map(key => {
                            const checked = newUserFeatures[key];
                            const unavailable = isFeatureUnavailable(key);
                            return (
                              <label
                                className={`calle-admin-feature-option${checked ? ' is-checked' : ''}${unavailable ? ' is-disabled' : ''}`}
                                key={key}
                              >
                                <input
                                  type="checkbox"
                                  className="calle-admin-feature-checkbox"
                                  checked={checked}
                                  disabled={unavailable}
                                  onChange={event => setNewUserFeatures(prev => ({ ...prev, [key]: event.target.checked }))}
                                  aria-label={`${USER_FEATURE_LABELS[key]} für neuen Benutzer`}
                                />
                                <span className="calle-admin-feature-check" aria-hidden="true"><Check size={13} strokeWidth={3} /></span>
                                <span className="calle-admin-feature-text">
                                  <span className="calle-admin-feature-label">{USER_FEATURE_LABELS[key]}</span>
                                  <span className="calle-admin-feature-state">{unavailable ? 'Nicht verfügbar' : checked ? 'Aktiv' : 'Inaktiv'}</span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </form>

                <div className="calle-admin-list-card">
                  <div className="calle-admin-list-toolbar">
                    <label className="calle-admin-search">
                      <Search aria-hidden="true" />
                      <input
                        type="search"
                        value={userQuery}
                        onChange={e => setUserQuery(e.target.value)}
                        placeholder="Benutzer suchen …"
                        aria-label="Benutzer suchen"
                      />
                    </label>
                    <label className="calle-admin-select-all">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={handleSelectAllUsers}
                        disabled={!filteredMutableUsers.length}
                      />
                      <span>Alle sichtbaren auswählen</span>
                    </label>
                  </div>
                  {selectedUsers.length > 0 && (
                    <div className="calle-admin-bulk">
                      <strong>{selectedUsers.length} ausgewählt</strong>
                      <button type="button" className="calle-admin-mini-btn is-active" onClick={() => void handleBulkUpdateStatus('ACTIVE')}>Aktiv</button>
                      <button type="button" className="calle-admin-mini-btn is-readonly" onClick={() => void handleBulkUpdateStatus('READ_ONLY')}>Nur Lesen</button>
                      <button type="button" className="calle-admin-mini-btn is-blocked" onClick={() => void handleBulkUpdateStatus('BLOCKED')}>Sperren</button>
                    </div>
                  )}
                  <div className="calle-admin-user-list">
                    {filteredUsers.length === 0 ? (
                      <div className="calle-admin-empty">
                        <User aria-hidden="true" />
                        <span>{users.length === 0 ? 'Noch keine Benutzer.' : 'Keine Treffer.'}</span>
                      </div>
                    ) : filteredUsers.map(u => {
                      const statusKey = statusOf(u);
                      const isUserAdmin = statusKey === 'ADMIN';
                      const userFeatures = featuresOf(u);
                      const featuresOpen = Boolean(expandedFeatures[u.username]);
                      const featureBusy = Boolean(featureSaving[u.username]);
                      return (
                        <div className="calle-admin-user" key={u.username}>
                          <div className="calle-admin-user-main">
                            <input
                              type="checkbox"
                              className="calle-admin-checkbox"
                              checked={selectedUsers.includes(u.username)}
                              onChange={() => handleSelectUser(u.username)}
                              disabled={isUserAdmin}
                              aria-label={`${u.username} auswählen`}
                            />
                            <div className="calle-admin-user-info">
                              <span className="calle-admin-user-name">{u.username}</span>
                              <span className={`calle-admin-badge is-${statusKey.toLowerCase()}`}>{statusLabel(statusKey)}</span>
                            </div>
                          </div>
                          {isUserAdmin ? (
                            <span className="calle-admin-muted-note">Nicht änderbar</span>
                          ) : (
                            <div className="calle-admin-user-controls">
                              <select
                                className="calle-admin-select"
                                value={statusKey}
                                onChange={e => void handleUpdateStatus(u.username, e.target.value as UserStatus)}
                                aria-label={`Status von ${u.username}`}
                              >
                                <option value="ACTIVE">Aktiv</option>
                                <option value="READ_ONLY">Nur Lesen</option>
                                <option value="BLOCKED">Gesperrt</option>
                              </select>
                              <div className="calle-admin-pin-box">
                                <input
                                  type="password"
                                  value={pinEdits[u.username] || ''}
                                  onChange={e => setPinEdits(prev => ({ ...prev, [u.username]: e.target.value.replace(/\D/g, '').slice(0, 4) }))}
                                  placeholder="PIN"
                                  title="Optional: Neue Start-PIN (4 Ziffern). Leer lassen, damit der Benutzer selbst eine PIN festlegt."
                                  inputMode="numeric"
                                  pattern="[0-9]{4}"
                                  maxLength={4}
                                  aria-label={`Neue PIN für ${u.username}`}
                                  onKeyDown={event => {
                                    if (event.key === 'Enter') {
                                      event.preventDefault();
                                      void handleSetUserPin(u.username);
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => void handleSetUserPin(u.username)}
                                  disabled={(pinEdits[u.username] || '').length !== 4}
                                  title="Neue Start-PIN setzen"
                                >
                                  <KeyRound aria-hidden="true" />
                                  PIN setzen
                                </button>
                              </div>
                              <button
                                type="button"
                                className="calle-admin-icon-btn"
                                onClick={() => void handleResetPin(u.username)}
                                title="PIN zurücksetzen"
                              >
                                <KeyRound aria-hidden="true" />
                                PIN zurücksetzen
                              </button>
                              <button
                                type="button"
                                className="calle-admin-icon-btn is-danger"
                                onClick={() => void handleDeleteUser(u.username)}
                                title="Benutzer löschen"
                              >
                                <Trash2 aria-hidden="true" />
                                Löschen
                              </button>
                            </div>
                          )}
                          {!isUserAdmin && (
                            <div className="calle-admin-user-features">
                              <button
                                type="button"
                                className="calle-admin-features-toggle"
                                aria-expanded={featuresOpen}
                                onClick={() => setExpandedFeatures(prev => ({ ...prev, [u.username]: !prev[u.username] }))}
                              >
                                <span>Features</span>
                                <small>{featureBusy ? 'Speichert …' : `${countEnabledFeatures(userFeatures)}/5 aktiv`}</small>
                                <ChevronDown aria-hidden="true" />
                              </button>
                              {featuresOpen && (
                                <div className="calle-admin-features-panel">
                                  <div className="calle-admin-features-list" role="group" aria-label={`Features von ${u.username}`}>
                                    {USER_FEATURE_KEYS.map(key => {
                                      const checked = userFeatures[key];
                                      const unavailable = isFeatureUnavailable(key);
                                      const disabled = featureBusy || unavailable;
                                      return (
                                        <label
                                          className={`calle-admin-feature-option${checked ? ' is-checked' : ''}${disabled ? ' is-disabled' : ''}`}
                                          key={key}
                                        >
                                          <input
                                            type="checkbox"
                                            className="calle-admin-feature-checkbox"
                                            checked={checked}
                                            disabled={disabled}
                                            onChange={() => void handleToggleUserFeature(u, key)}
                                            aria-label={`${USER_FEATURE_LABELS[key]} für ${u.username} ${checked ? 'deaktivieren' : 'aktivieren'}`}
                                          />
                                          <span className="calle-admin-feature-check" aria-hidden="true"><Check size={13} strokeWidth={3} /></span>
                                          <span className="calle-admin-feature-text">
                                            <span className="calle-admin-feature-label">{USER_FEATURE_LABELS[key]}</span>
                                            <span className="calle-admin-feature-state">{unavailable ? 'Nicht verfügbar' : checked ? 'Aktiv' : 'Inaktiv'}</span>
                                          </span>
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'categories' && (
              <div className="calle-admin-panel" role="tabpanel" aria-label="Kategorien">
                <div className="calle-admin-card">
                  <div className="calle-admin-section-head">
                    <h2>Kategorien</h2>
                    <button
                      type="button"
                      className="calle-admin-primary"
                      onClick={() => void handleSaveCategories()}
                      disabled={!categoryDirty || categorySaving}
                    >
                      {categorySaving ? 'Speichert …' : 'Speichern'}
                    </button>
                  </div>
                  <form
                    className="calle-admin-cat-add"
                    onSubmit={event => { event.preventDefault(); handleAddCategory(); }}
                  >
                    <input
                      type="color"
                      className="calle-admin-color"
                      value={newCatColor}
                      onChange={e => setNewCatColor(e.target.value)}
                      aria-label="Farbe der neuen Kategorie"
                      title="Farbe wählen"
                    />
                    <input
                      className="calle-admin-input"
                      type="text"
                      value={newCatName}
                      onChange={e => setNewCatName(e.target.value)}
                      placeholder="Neue Kategorie"
                      aria-label="Name der neuen Kategorie"
                    />
                    <button type="submit" className="calle-admin-primary" disabled={!newCatName.trim()}>
                      <Plus aria-hidden="true" />
                      Hinzufügen
                    </button>
                  </form>
                </div>
                <div className="calle-admin-card">
                  <div className="calle-admin-cat-grid">
                    {categories.length === 0 ? (
                      <div className="calle-admin-empty">
                        <Palette aria-hidden="true" />
                        <span>Noch keine Kategorien.</span>
                      </div>
                    ) : categories.map(c => (
                      <div className="calle-admin-cat-row" key={c.id}>
                        <input
                          type="color"
                          value={c.color}
                          onChange={e => handleUpdateCategory(c.id, c.name, e.target.value, !!c.locked)}
                          className="calle-admin-cat-color"
                          aria-label={`Farbe von ${c.name}`}
                          title="Farbe ändern"
                        />
                        <input
                          type="text"
                          className="calle-admin-input"
                          value={c.name}
                          onChange={e => handleUpdateCategory(c.id, e.target.value, c.color, !!c.locked)}
                          aria-label={`Name von ${c.name}`}
                        />
                        <button
                          type="button"
                          className={`calle-admin-lock-btn${c.locked ? ' is-locked' : ''}`}
                          onClick={() => handleUpdateCategory(c.id, c.name, c.color, !c.locked)}
                          title={c.locked ? 'Kategorie entsperren' : 'Kategorie sperren'}
                          aria-label={c.locked ? `Kategorie ${c.name} entsperren` : `Kategorie ${c.name} sperren`}
                          aria-pressed={!!c.locked}
                        >
                          {c.locked ? <Lock aria-hidden="true" /> : <Unlock aria-hidden="true" />}
                        </button>
                        <button
                          type="button"
                          className="calle-admin-icon-btn is-danger"
                          onClick={() => handleDeleteCategory(c.id)}
                          title="Kategorie löschen"
                          aria-label={`Kategorie ${c.name} löschen`}
                        >
                          <Trash2 aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'courses' && (
              <div className="calle-admin-panel" role="tabpanel" aria-label="Kurse">
                <form
                  className="calle-admin-card calle-admin-add"
                  onSubmit={event => { event.preventDefault(); void handleAddCourse(); }}
                >
                  <div className="calle-admin-add-head">
                    <h3>Neuer Kurs</h3>
                  </div>
                  <div className="calle-admin-form-grid is-course">
                    <label className="calle-admin-field">
                      <span>Kursname</span>
                      <input
                        className="calle-admin-input"
                        type="text"
                        value={newCourseName}
                        onChange={e => setNewCourseName(e.target.value)}
                        placeholder="z. B. MA1, de1, Chor"
                      />
                    </label>
                    <label className="calle-admin-field">
                      <span>Lehrkraft</span>
                      <input
                        className="calle-admin-input"
                        type="text"
                        value={newCourseTeacher}
                        onChange={e => setNewCourseTeacher(e.target.value)}
                        placeholder="z. B. Kön, Hof1"
                      />
                    </label>
                    <label className="calle-admin-field">
                      <span>Bereich</span>
                      <select
                        className="calle-admin-select"
                        value={newCourseType}
                        onChange={e => setNewCourseType(e.target.value as 'LK' | 'GK' | 'AG')}
                      >
                        <option value="LK">Leistungskurs (LK)</option>
                        <option value="GK">Grundkurs (GK)</option>
                        <option value="AG">Arbeitsgemeinschaft (AG)</option>
                      </select>
                    </label>
                    <button
                      type="submit"
                      className="calle-admin-primary calle-admin-add-submit"
                      disabled={!newCourseName.trim() || !newCourseTeacher.trim()}
                    >
                      <Plus aria-hidden="true" />
                      Hinzufügen
                    </button>
                  </div>
                </form>

                <div className="calle-admin-course-sections">
                  {([
                    { type: 'LK' as const, title: 'Leistungskurse', short: 'LK', list: lks, color: '#0f766e' },
                    { type: 'GK' as const, title: 'Grundkurse', short: 'GK', list: gks, color: '#3b82f6' },
                    { type: 'AG' as const, title: 'Arbeitsgemeinschaften', short: 'AG', list: ags, color: '#10b981' },
                  ]).map(({ type, title, short, list, color }) => {
                    const isTargetSection = dragOverSection === type;
                    return (
                      <section
                        key={type}
                        className={`calle-admin-course-section${isTargetSection ? ' is-drop-target' : ''}`}
                        onDragOver={e => handleDragOverSection(e, type)}
                        onDrop={e => handleDropOnSection(e, type)}
                        aria-label={title}
                      >
                        <div className="calle-admin-course-section-head">
                          <div className="calle-admin-course-section-title">
                            <span className="calle-admin-course-dot" style={{ backgroundColor: color }} aria-hidden="true" />
                            <h3>{title} <em>{short}</em></h3>
                            <span className="calle-admin-count-pill">{list.length} {list.length === 1 ? 'Kurs' : 'Kurse'}</span>
                          </div>
                        </div>

                        {list.length === 0 ? (
                          <div className="calle-admin-course-empty">
                            Keine Kurse
                          </div>
                        ) : (
                          <div className="calle-admin-course-grid">
                            {list.map((c, index) => {
                              const isBeingDragged = draggedCourseId === c.id;
                              const isDragOver = dragOverCourseId === c.id;
                              return (
                                <article
                                  key={c.id}
                                  draggable
                                  onDragStart={e => handleDragStart(e, c.id)}
                                  onDragEnd={handleDragEnd}
                                  onDragOver={e => handleDragOverCard(e, c.id, type)}
                                  onDrop={e => handleDropOnCard(e, c)}
                                  className={`calle-admin-course-card${isBeingDragged ? ' is-dragging' : ''}${isDragOver ? ' is-drag-over' : ''}`}
                                >
                                  <div className="calle-admin-course-top">
                                    <span className="calle-admin-drag-handle" title="Verschieben" aria-hidden="true">
                                      <GripVertical />
                                    </span>
                                    <div className="calle-admin-course-inputs">
                                      <input
                                        className="is-name"
                                        type="text"
                                        value={c.name}
                                        onChange={e => void handleUpdateCourse(c.id, e.target.value, c.teacher, c.type)}
                                        placeholder="Name"
                                        title="Kursname bearbeiten"
                                        aria-label={`Kursname von ${c.name}`}
                                      />
                                      <input
                                        className="is-teacher"
                                        type="text"
                                        value={c.teacher}
                                        onChange={e => void handleUpdateCourse(c.id, c.name, e.target.value, c.type)}
                                        placeholder="Lehrkraft"
                                        title="Lehrkraft bearbeiten"
                                        aria-label={`Lehrkraft von ${c.name}`}
                                      />
                                    </div>
                                    <button
                                      type="button"
                                      className="calle-admin-course-delete"
                                      onClick={() => void handleDeleteCourse(c.id)}
                                      title="Kurs löschen"
                                      aria-label={`Kurs ${c.name} löschen`}
                                    >
                                      <Trash2 aria-hidden="true" />
                                    </button>
                                  </div>
                                  <div className="calle-admin-course-footer">
                                    <select
                                      value={c.type}
                                      onChange={e => void handleChangeCourseType(c.id, e.target.value as 'LK' | 'GK' | 'AG')}
                                      title="Bereich wechseln (LK / GK / AG)"
                                      aria-label={`Bereich von ${c.name}`}
                                    >
                                      <option value="LK">LK</option>
                                      <option value="GK">GK</option>
                                      <option value="AG">AG</option>
                                    </select>
                                    <div className="calle-admin-move">
                                      <button
                                        type="button"
                                        onClick={() => void handleMoveWithinSection(c.id, 'left')}
                                        disabled={index === 0}
                                        title="Nach links verschieben"
                                        aria-label={`${c.name} nach links verschieben`}
                                      >
                                        <ArrowLeft aria-hidden="true" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleMoveWithinSection(c.id, 'right')}
                                        disabled={index === list.length - 1}
                                        title="Nach rechts verschieben"
                                        aria-label={`${c.name} nach rechts verschieben`}
                                      >
                                        <ArrowRight aria-hidden="true" />
                                      </button>
                                    </div>
                                  </div>
                                </article>
                              );
                            })}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>
        <PageLegalFooter themeMode={isDark ? 'dark' : 'light'} className="mobile-only calle-admin-page-footer" />
      </div>
    </div>
  );
}
