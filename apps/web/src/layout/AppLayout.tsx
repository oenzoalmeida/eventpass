import { useState, type ReactNode } from 'react';
import { ROLE_LABEL, can, type Permission } from '@syncflow/shared';
import { Link, useRouter } from '../router/router';
import { useAuth } from '../auth/useAuth';
import { ThemeToggle, Button } from '../components/ui';

interface NavItem {
  href: string;
  label: string;
  permission?: Permission;
}

const NAV: NavItem[] = [
  { href: '/', label: 'Visão geral' },
  { href: '/tarefas', label: 'Tarefas' },
  { href: '/filas', label: 'Filas' },
  { href: '/workers', label: 'Workers' },
  { href: '/falhas', label: 'Falhas' },
  { href: '/desempenho', label: 'Desempenho' },
  { href: '/configuracoes', label: 'Configurações' },
  { href: '/api', label: 'API' },
];

export function AppLayout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const { path } = useRouter();
  const [open, setOpen] = useState(false);

  const items = NAV.filter((i) => !i.permission || (user && can(user.role, i.permission)));
  const isActive = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));

  return (
    <div className="min-h-screen">
      <a
        href="#conteudo"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2"
      >
        Pular para o conteúdo
      </a>
      <header className="sticky top-0 z-40 border-b border-border bg-surface/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4">
          <Link href="/" className="flex items-baseline gap-2 font-bold tracking-tight">
            <span className="text-primary">sync</span>
            <span className="text-fg">flow</span>
            {user?.orgIsDemo && (
              <span className="rounded bg-warning/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-warning-strong">
                demo
              </span>
            )}
          </Link>
          <nav aria-label="Principal" className="ml-4 hidden items-center gap-1 xl:flex">
            {items.map((i) => (
              <Link
                key={i.href}
                href={i.href}
                aria-current={isActive(i.href) ? 'page' : undefined}
                className={`rounded-lg px-3 py-1.5 text-sm ${
                  isActive(i.href)
                    ? 'bg-surface-muted font-semibold text-fg'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                {i.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <span className="hidden sm:block">
              <ThemeToggle />
            </span>
            <span className="hidden text-xs text-fg-muted sm:inline">
              {user?.name} · {user ? ROLE_LABEL[user.role] : ''}
            </span>
            <Button variant="ghost" size="sm" onClick={() => void logout()}>
              Sair
            </Button>
            <button
              type="button"
              className="rounded-lg p-2 text-fg-muted hover:bg-surface-muted xl:hidden"
              aria-expanded={open}
              aria-label="Abrir menu"
              onClick={() => setOpen((o) => !o)}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M3 5h14M3 10h14M3 15h14" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
        {open && (
          <nav aria-label="Principal" className="border-t border-border px-4 py-2 xl:hidden">
            <div className="py-2 sm:hidden">
              <ThemeToggle />
            </div>
            {items.map((i) => (
              <Link
                key={i.href}
                href={i.href}
                onClick={() => setOpen(false)}
                aria-current={isActive(i.href) ? 'page' : undefined}
                className={`block rounded-lg px-3 py-2 text-sm ${
                  isActive(i.href) ? 'bg-surface-muted font-semibold' : 'text-fg-muted'
                }`}
              >
                {i.label}
              </Link>
            ))}
          </nav>
        )}
      </header>
      <main id="conteudo" className="mx-auto max-w-7xl px-4 py-6">
        {children}
      </main>
    </div>
  );
}
