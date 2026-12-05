import { useEffect, useState, type FormEvent } from 'react';
import { loginRequestSchema } from '@syncflow/shared';
import { Button, Card, CardDescription, Input, PasswordInput } from '../components/ui';
import { useAuth } from '../auth/useAuth';
import { ApiRequestError } from '../lib/api';

type FieldErrors = Partial<Record<'email' | 'password', string>>;

interface DemoConfig {
  accounts: Array<{ email: string; role: string }>;
  password: string;
  retentionHours: number;
}

const ROLE_NAMES: Record<string, string> = { operator: 'operador', viewer: 'leitor' };

export function LoginPage() {
  const [demo, setDemo] = useState<DemoConfig | null>(null);
  useEffect(() => {
    fetch('/api/public-config')
      .then((r) => (r.ok ? r.json() : null))
      .then((c: { demo: DemoConfig | null } | null) => setDemo(c?.demo ?? null))
      .catch(() => setDemo(null));
  }, []);

  const { login } = useAuth();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFormError(null);
    const data = Object.fromEntries(new FormData(e.currentTarget));
    const parsed = loginRequestSchema.safeParse(data);
    if (!parsed.success) {
      const f = parsed.error.flatten().fieldErrors;
      setErrors({ email: f.email?.[0], password: f.password?.[0] });
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await login(parsed.data);
    } catch (err) {
      setFormError(err instanceof ApiRequestError ? err.message : 'Não foi possível entrar agora.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main id="conteudo" className="login-scene mx-auto flex max-w-sm flex-col pt-12">
      <div className="login-scene-bg" aria-hidden="true" />
      <Card className="login-glass">
        <h1 className="text-xl font-semibold text-fg">Entrar no painel</h1>
        <CardDescription>Use o e-mail e a senha da sua organização.</CardDescription>
        <form className="mt-5 space-y-4" onSubmit={onSubmit} noValidate>
          {formError && (
            <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
              {formError}
            </p>
          )}
          <Input
            name="email"
            type="email"
            label="E-mail"
            autoComplete="username"
            required
            error={errors.email}
          />
          <PasswordInput
            name="password"
            label="Senha"
            autoComplete="current-password"
            required
            error={errors.password}
          />
          <Button type="submit" className="w-full" loading={submitting}>
            Entrar
          </Button>
        </form>
      </Card>
      {demo && (
        <Card className="login-glass mt-4" data-testid="demo-access">
          <h2 className="text-sm font-semibold text-fg">Demonstração pública</h2>
          <p className="mt-1 text-sm text-fg-muted">
            Contas compartilhadas, sem dados pessoais. As tarefas criadas aqui são apagadas depois
            de {demo.retentionHours} horas, e o primeiro acesso após um período parado pode demorar.
          </p>
          <ul className="mt-2 space-y-1 text-sm text-fg">
            {demo.accounts.map((a) => (
              <li key={a.email}>
                <code>{a.email}</code> ({ROLE_NAMES[a.role] ?? a.role})
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm text-fg">
            Senha: <code>{demo.password}</code>
          </p>
        </Card>
      )}
    </main>
  );
}
