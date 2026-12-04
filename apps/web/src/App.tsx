import { PageSkeleton } from './components/ui';
import { useAuth } from './auth/useAuth';
import { Link, matchPath, useRouter } from './router/router';
import { AppLayout } from './layout/AppLayout';
import { LoginPage } from './pages/LoginPage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { OverviewPage } from './pages/OverviewPage';
import { TasksPage } from './pages/TasksPage';
import { NewTaskPage } from './pages/NewTaskPage';
import { TaskDetailPage } from './pages/TaskDetailPage';
import { QueuesPage } from './pages/QueuesPage';
import { WorkersPage } from './pages/WorkersPage';
import { FailuresPage } from './pages/FailuresPage';
import { PerformancePage } from './pages/PerformancePage';
import { SettingsPage } from './pages/SettingsPage';
import { ApiDocsPage } from './pages/ApiDocsPage';

function NotFound() {
  return (
    <div className="py-16 text-center">
      <h1 className="text-xl font-bold">Página não encontrada</h1>
      <p className="mt-2 text-fg-muted">
        <Link href="/" className="text-primary underline">
          Voltar à visão geral
        </Link>
      </p>
    </div>
  );
}

function Routes({ path }: { path: string }) {
  let m: Record<string, string> | null;
  if (path === '/') return <OverviewPage />;
  if (path === '/tarefas') return <TasksPage />;
  if (path === '/tarefas/nova') return <NewTaskPage />;
  if ((m = matchPath('/tarefas/:id', path)) && /^\d+$/.test(m.id!))
    return <TaskDetailPage key={m.id} id={Number(m.id)} />;
  if (path === '/filas') return <QueuesPage />;
  if (path === '/workers') return <WorkersPage />;
  if (path === '/falhas') return <FailuresPage />;
  if (path === '/desempenho') return <PerformancePage />;
  if (path === '/configuracoes') return <SettingsPage />;
  if (path === '/api') return <ApiDocsPage />;
  return <NotFound />;
}

export function App() {
  const { status, user } = useAuth();
  const { path } = useRouter();

  if (status === 'loading') return <PageSkeleton />;
  if (status === 'anonymous') return <LoginPage />;
  if (user?.mustChangePassword) return <ChangePasswordPage />;

  return (
    <AppLayout>
      <Routes path={path} />
    </AppLayout>
  );
}
