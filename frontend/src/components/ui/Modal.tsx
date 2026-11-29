import React, { useEffect, useRef } from 'react';
import { useTheme } from '../../contexts/ThemeContext';

const MONO = 'ui-monospace, "SFMono-Regular", Menlo, "Cascadia Mono", monospace';
let openModalCount = 0;
let previousBodyOverflow = '';

interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    children: React.ReactNode;
    footer?: React.ReactNode;
    size?: 'sm' | 'md' | 'lg' | 'xl';
    theme?: 'light' | 'dark';
}

const THEMES = {
    light: {
        bg: '#EAE7DA', panel: '#FBFAF4', panel2: '#F1EFE3', ink: '#23261E', sub: '#6E705F',
        line: '#D4D1C0', bar: '#F1EFE3', barSub: '#8A8C7A', accent: '#2B4C7E',
    },
    dark: {
        bg: '#0E1116', panel: '#161B22', panel2: '#1C232E', ink: '#E6EDF3', sub: '#8B98A6',
        line: '#2A313C', bar: '#080A0E', barSub: '#8B98A6', accent: '#36C2CE',
    },
};

const Modal: React.FC<ModalProps> = ({ isOpen, onClose, title, children, footer, size = 'md', theme }) => {
    const overlayRef = useRef<HTMLDivElement>(null);
    const { theme: globalTheme } = useTheme();
    const activeTheme = theme || globalTheme;
    const C = THEMES[activeTheme];

    useEffect(() => {
        const handleEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        if (isOpen) {
            document.addEventListener('keydown', handleEsc);
            if (openModalCount === 0) previousBodyOverflow = document.body.style.overflow;
            openModalCount += 1;
            document.body.style.overflow = 'hidden';
        }
        return () => {
            document.removeEventListener('keydown', handleEsc);
            if (isOpen) {
                openModalCount -= 1;
                if (openModalCount === 0) document.body.style.overflow = previousBodyOverflow;
            }
        };
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const widths = { sm: 400, md: 560, lg: 780, xl: 1100 };

    return (
        <div style={{
            position: 'fixed', inset: 0,
            background: activeTheme === 'light' ? 'rgba(35, 38, 30, 0.5)' : 'rgba(8, 10, 14, 0.7)',
            backdropFilter: 'blur(3px)',
            display: 'grid', placeItems: 'center', padding: '16px', zIndex: 1060
        }} ref={overlayRef} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => { if (e.target === overlayRef.current) onClose(); }}>
            <div style={{
                background: C.panel,
                width: '100%',
                maxWidth: widths[size],
                border: `2px solid ${C.ink}`,
                borderRadius: 0,
                boxShadow: '0 10px 30px rgba(0,0,0,0.15)',
                display: 'flex',
                flexDirection: 'column',
                maxHeight: '90vh'
            }}>
                {/* Header */}
                <div style={{
                    padding: '12px 16px',
                    background: C.bar,
                    color: C.ink,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderBottom: `1px solid ${C.line}`
                }}>
                    <h3 style={{ margin: 0, fontFamily: MONO, fontSize: '13px', fontWeight: 700, letterSpacing: '1px', textTransform: 'uppercase', color: C.ink }}>{title}</h3>
                    <button onClick={onClose} style={{
                        background: 'transparent',
                        border: 'none',
                        color: C.ink,
                        fontSize: '20px',
                        lineHeight: 1,
                        cursor: 'pointer',
                        padding: '0 4px',
                        opacity: 0.7,
                        transition: 'opacity 0.2s',
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.opacity = '1')}
                    onMouseLeave={(e) => (e.currentTarget.style.opacity = '0.7')}
                    aria-label="Close"
                    title="Close"
                    >&times;</button>
                </div>

                {/* Body */}
                <div style={{ padding: '18px 20px', overflowY: 'auto', color: C.ink }}>
                    {children}
                </div>

                {/* Footer */}
                {footer && (
                    <div style={{
                        padding: '12px 16px',
                        background: C.panel2,
                        borderTop: `1px solid ${C.line}`,
                        display: 'flex',
                        justifyContent: 'flex-end',
                        gap: '8px'
                    }}>
                        {footer}
                    </div>
                )}
            </div>
        </div>
    );
};

export default Modal;
