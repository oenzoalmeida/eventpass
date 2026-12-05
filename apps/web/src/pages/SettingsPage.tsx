import { useState, type FormEvent } from 'react';
import { ROLES, ROLE_LABEL, ROLE_PERMISSIONS, PERMISSIONS, can, type Role } from '@syncflow/shared';
import { api } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { useAuth } from '../auth/useAuth';
import {
  Badge,
  Button,
  Card,
  CardTitle,
  Input,
  Loading,
  ErrorState,
  Alert,
} from '../components/ui';
import { formatDateTime } from '../lib/format';

const PERMISSION_LABEL: Record<string, string> = {
  'tasks:read': 'Ver tarefas',
  'tasks:write': 'Criar/cancelar/reprocessar',
  'queues:write': 'Gerenciar filas',
  'users:manage': 'Gerenciar usuários',
  'keys:manage': 'Gerenciar chaves de API',
};

/** Configurações: usuários da organização, chaves de API e matriz de permissões. */
// Regiões com rolagem precisam ser alcançáveis pelo teclado (WCAG 2.1.1; axe: scrollable-region-focusable).
const SCROLLABLE = { tabIndex: 0 };

export function SettingsPage() {
  const { user } = useAuth();
  const users = useAsync(() => api.orgUsers(), []);
  const keys = useAsync(() => api.apiKeys(), []);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newSecret, setNewSecret] = useState<string | null>(null);

  const canUsers = user ? can(user.role, 'users:manage') : false;
  const canKeys = user ? can(user.role, 'keys:manage') : false;

  async function createUser(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const raw = Object.fromEntries(new FormData(e.currentTarget));
    try {
      await api.createUser({
        email: String(raw.email ?? ''),
        name: String(raw.name ?? ''),
        role: String(raw.role ?? 'viewer') as Exclude<Role, 'owner'>,
        temporaryPassword: String(raw.temporaryPassword ?? ''),
      });
      setNotice('Usuário criado. Ele precisará trocar a senha no primeiro acesso.');
      (e.target as HTMLFormElement).reset();
      users.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao criar usuário.');
    }
  }

  async function setRole(id: number, role: string) {
    setError(null);
    try {
      await api.updateUser(id, { role: role as Exclude<Role, 'owner'> });
      users.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao alterar papel.');
    }
  }

  async function toggleDisabled(id: number, disabled: boolean) {
    setError(null);
    try {
      await api.updateUser(id, { disabled: !disabled });
      users.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar usuário.');
    }
  }

  async function createKey(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNewSecret(null);
    const raw = Object.fromEntries(new FormData(e.currentTarget));
    try {
      const res = await api.createApiKey({
        name: String(raw.name ?? ''),
        role: String(raw.role ?? 'operator') as 'operator' | 'viewer',
      });
      setNewSecret(res.secret);
      (e.target as HTMLFormElement).reset();
      keys.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao criar chave.');
    }
  }

  async function revokeKey(id: number) {
    setError(null);
    try {
      await api.revokeApiKey(id);
      keys.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao revogar chave.');
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Configurações</h1>
      {error && (
        <Alert tone="danger" title="Erro">
          {error}
        </Alert>
      )}
      {notice && <Alert tone="success">{notice}</Alert>}

      <Card>
        <CardTitle>Usuários da organização</CardTitle>
        {users.status === 'loading' && <Loading />}
        {users.status === 'error' && <ErrorState error={users.error} onRetry={users.reload} />}
        {users.status === 'success' && (
          <div className="mt-3 overflow-x-auto" {...SCROLLABLE}>
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-fg-muted">
                  <th className="px-2 py-2">Nome</th>
                  <th className="px-2 py-2">E-mail</th>
                  <th className="px-2 py-2">Papel</th>
                  <th className="px-2 py-2">Status</th>
                  {canUsers && (
                    <th className="px-2 py-2">
                      <span className="sr-only">Ações</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {users.data.map((u) => (
                  <tr key={u.id} className="border-b border-border last:border-0">
                    <td className="px-2 py-2">
                      {u.name}
                      {u.id === user?.id && <span className="text-fg-muted"> (você)</span>}
                    </td>
                    <td className="px-2 py-2">{u.email}</td>
                    <td className="px-2 py-2">
                      {canUsers && u.role !== 'owner' && u.id !== user?.id ? (
                        <select
                          value={u.role}
                          onChange={(e) => void setRole(u.id, e.target.value)}
                          aria-label={`Papel de ${u.name}`}
                          className="h-8 rounded-lg border border-border bg-surface px-2 text-sm"
                        >
                          {ROLES.filter((r) => r !== 'owner').map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABEL[r]}
                            </option>
                          ))}
                        </select>
                      ) : (
                        ROLE_LABEL[u.role]
                      )}
                    </td>
                    <td className="px-2 py-2">
                      {u.disabled ? (
                        <Badge tone="danger">desativado</Badge>
                      ) : (
                        <Badge tone="success">ativo</Badge>
                      )}
                    </td>
                    {canUsers && (
                      <td className="px-2 py-2 text-right">
                        {u.role !== 'owner' && u.id !== user?.id && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void toggleDisabled(u.id, u.disabled)}
                          >
                            {u.disabled ? 'Reativar' : 'Desativar'}
                          </Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canUsers && (
          <form
            onSubmit={(e) => void createUser(e)}
            className="mt-4 grid gap-3 border-t border-border pt-4 sm:grid-cols-4"
          >
            <Input label="Nome" name="name" required />
            <Input label="E-mail" name="email" type="email" required />
            <label className="text-sm font-medium">
              Papel
              <select
                name="role"
                className="mt-1.5 h-11 w-full rounded-lg border border-border-strong bg-surface px-3 text-sm"
              >
                {ROLES.filter((r) => r !== 'owner').map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
            </label>
            <Input
              label="Senha temporária"
              name="temporaryPassword"
              type="password"
              required
              minLength={12}
              hint="Mín. 12 caracteres"
            />
            <div className="sm:col-span-4">
              <Button type="submit" size="sm">
                Adicionar usuário
              </Button>
            </div>
          </form>
        )}
      </Card>

      <Card>
        <CardTitle>Chaves de API</CardTitle>
        <p className="mt-1 text-sm text-fg-muted">
          Acesso programático via <code>Authorization: Bearer</code>. O segredo só aparece na
          criação.
        </p>
        {newSecret && (
          <Alert tone="warning" title="Guarde o segredo agora" className="mt-3">
            <code className="break-all font-mono text-xs">{newSecret}</code>
          </Alert>
        )}
        {keys.status === 'loading' && <Loading />}
        {keys.status === 'success' && (
          <ul className="mt-3 space-y-2 text-sm">
            {keys.data.length === 0 && <li className="text-fg-muted">Nenhuma chave criada.</li>}
            {keys.data.map((k) => (
              <li
                key={k.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
              >
                <span>
                  <span className="font-medium">{k.name}</span>{' '}
                  <code className="text-xs text-fg-muted">{k.prefix}…</code>{' '}
                  <Badge tone={k.revokedAt ? 'danger' : 'success'}>
                    {k.revokedAt ? 'revogada' : 'ativa'}
                  </Badge>{' '}
                  <Badge tone="neutral">{ROLE_LABEL[k.role]}</Badge>
                </span>
                <span className="flex items-center gap-2 text-xs text-fg-muted">
                  {k.lastUsedAt ? `último uso ${formatDateTime(k.lastUsedAt)}` : 'nunca usada'}
                  {canKeys && !k.revokedAt && (
                    <Button variant="ghost" size="sm" onClick={() => void revokeKey(k.id)}>
                      Revogar
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {canKeys && (
          <form
            onSubmit={(e) => void createKey(e)}
            className="mt-4 grid gap-3 border-t border-border pt-4 sm:grid-cols-3"
          >
            <Input label="Nome" name="name" required placeholder="ex.: integração-ci" />
            <label className="text-sm font-medium">
              Papel da chave
              <select
                name="role"
                className="mt-1.5 h-11 w-full rounded-lg border border-border-strong bg-surface px-3 text-sm"
              >
                <option value="operator">Operador</option>
                <option value="viewer">Leitor</option>
              </select>
            </label>
            <div className="flex items-end">
              <Button type="submit" size="sm">
                Criar chave
              </Button>
            </div>
          </form>
        )}
      </Card>

      <Card>
        <CardTitle>Matriz de permissões</CardTitle>
        <div className="mt-3 overflow-x-auto" {...SCROLLABLE}>
          <table className="w-full min-w-[520px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-fg-muted">
                <th className="px-2 py-2">Permissão</th>
                {ROLES.map((r) => (
                  <th key={r} className="px-2 py-2">
                    {ROLE_LABEL[r]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PERMISSIONS.map((p) => (
                <tr key={p} className="border-b border-border last:border-0">
                  <td className="px-2 py-2">{PERMISSION_LABEL[p] ?? p}</td>
                  {ROLES.map((r) => (
                    <td
                      key={r}
                      className="px-2 py-2"
                      aria-label={`${ROLE_LABEL[r]}: ${ROLE_PERMISSIONS[r].includes(p) ? 'sim' : 'não'}`}
                    >
                      {ROLE_PERMISSIONS[r].includes(p) ? '✓' : '-'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
