import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import Modal from '../components/ui/Modal';
import { useLanguage } from './LanguageContext';

type NoticeKind = 'error' | 'success' | 'info';
type ConfirmOptions = { title?: string; confirmText?: string; destructive?: boolean };

type DialogRequest = {
    id: number;
    kind: 'notice' | 'confirm';
    message: string;
    noticeKind?: NoticeKind;
    options?: ConfirmOptions;
    resolve?: (confirmed: boolean) => void;
};

type DialogContextValue = {
    notify: (message: string, kind?: NoticeKind) => void;
    confirm: (message: string, options?: ConfirmOptions) => Promise<boolean>;
};

const DialogContext = createContext<DialogContextValue | null>(null);

export const DialogProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { t } = useLanguage();
    const [active, setActive] = useState<DialogRequest | null>(null);
    const queued = useRef<DialogRequest[]>([]);
    const nextId = useRef(0);
    const settledId = useRef<number | null>(null);
    const activeRef = useRef<DialogRequest | null>(null);

    const enqueue = useCallback((request: DialogRequest) => {
        if (activeRef.current) {
            queued.current.push(request);
        } else {
            activeRef.current = request;
            setActive(request);
        }
    }, []);

    const notify = useCallback((message: string, kind: NoticeKind = 'error') => {
        enqueue({ id: ++nextId.current, kind: 'notice', message, noticeKind: kind });
    }, [enqueue]);

    const confirm = useCallback((message: string, options?: ConfirmOptions) =>
        new Promise<boolean>((resolve) => {
            enqueue({ id: ++nextId.current, kind: 'confirm', message, options, resolve });
        }), [enqueue]);
    const contextValue = useMemo(() => ({ notify, confirm }), [notify, confirm]);

    const finish = useCallback((confirmed: boolean) => {
        const current = activeRef.current;
        if (!current || settledId.current === current.id) return;
        settledId.current = current.id;
        current.resolve?.(confirmed);
        const next = queued.current.shift() || null;
        activeRef.current = next;
        setActive(next);
    }, []);

    // Catch Escape before any page modal underneath this dialog receives it.
    useEffect(() => {
        if (!active) return;
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            finish(false);
        };
        document.addEventListener('keydown', handleEscape, true);
        return () => document.removeEventListener('keydown', handleEscape, true);
    }, [active, finish]);

    const isConfirm = active?.kind === 'confirm';
    const noticeKind = active?.noticeKind || 'error';
    const title = active?.options?.title || (isConfirm
        ? t('ยืนยันการดำเนินการ', 'Confirm action')
        : noticeKind === 'success' ? t('สำเร็จ', 'Success')
            : noticeKind === 'info' ? t('แจ้งให้ทราบ', 'Information')
                : t('เกิดข้อผิดพลาด', 'Error'));
    const iconColor = isConfirm ? 'var(--warning, #d97706)'
        : noticeKind === 'success' ? 'var(--success, #16a34a)'
            : noticeKind === 'info' ? 'var(--accent, #2b6cb0)' : 'var(--danger, #dc2626)';
    const Icon = isConfirm || noticeKind === 'error' ? AlertTriangle
        : noticeKind === 'success' ? CheckCircle2 : Info;

    return (
        <DialogContext.Provider value={contextValue}>
            {children}
            <Modal
                isOpen={!!active}
                onClose={() => finish(false)}
                title={title}
                size="sm"
                footer={isConfirm ? <>
                    <button className="btn btn-outline" autoFocus onClick={() => finish(false)}>{t('ยกเลิก', 'Cancel')}</button>
                    <button className={active?.options?.destructive ? 'btn btn-danger' : 'btn btn-primary'} onClick={() => finish(true)}>
                        {active?.options?.confirmText || t('ยืนยัน', 'Confirm')}
                    </button>
                </> : <button className="btn btn-primary" autoFocus onClick={() => finish(false)}>{t('ตกลง', 'OK')}</button>}
            >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, padding: '10px 0' }}>
                    <Icon size={30} color={iconColor} style={{ flexShrink: 0 }} />
                    <div style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere', lineHeight: 1.6 }}>{active?.message}</div>
                </div>
            </Modal>
        </DialogContext.Provider>
    );
};

export const useDialog = (): DialogContextValue => {
    const context = useContext(DialogContext);
    if (!context) throw new Error('useDialog must be used within DialogProvider');
    return context;
};
