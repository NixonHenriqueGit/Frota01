import { useState } from 'react';
import type { FormEvent } from 'react';
import { Fuel, KeyRound, ShieldCheck, UserCheck } from 'lucide-react';
import { loginWithPassword, setupInitialPasswords } from '../lib/api.ts';
import type { AuthStatusResponse, AuthUser, UserRole } from '../types.ts';

interface LoginScreenProps {
  authStatus: AuthStatusResponse;
  onAuthenticated: (token: string, user: AuthUser) => void;
  onRefreshStatus: () => Promise<void>;
}

const MANOBRISTA_NAMES = ['Diógenes', 'Djean'] as const;

export function LoginScreen({
  authStatus,
  onAuthenticated,
  onRefreshStatus,
}: LoginScreenProps) {
  // First-run setup state
  const [adminName, setAdminName] = useState('Administrador');
  const [setupAdminPwd, setSetupAdminPwd] = useState('');

  // Regular login state
  const [role, setRole] = useState<UserRole>('manobrista');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSetup(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (setupAdminPwd.trim().length < 4) {
      setError('A senha do Administrador precisa ter pelo menos 4 caracteres.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await setupInitialPasswords({
        adminName: adminName.trim() || 'Administrador',
        adminPassword: setupAdminPwd.trim(),
      });
      await onRefreshStatus();
      onAuthenticated(result.token, result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao configurar senha.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (role === 'manobrista' && !name.trim()) {
      setError('Selecione seu nome para identificar quem registrou o abastecimento.');
      return;
    }
    if (!password.trim()) {
      setError(
        role === 'admin'
          ? 'Digite a senha do Administrador para entrar.'
          : 'Digite a senha para entrar.'
      );
      return;
    }

    setSubmitting(true);
    try {
      const result = await loginWithPassword({
        role,
        name: name.trim(),
        password: password.trim(),
      });
      if (authStatus.staticMode && role === 'admin' && !authStatus.hasAdminPassword) {
        await onRefreshStatus();
      }
      onAuthenticated(result.token, result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível entrar.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-[440px]">
        <div className="mb-8 text-center">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-slate-900 text-white mb-4">
            <Fuel className="h-6 w-6" strokeWidth={2} />
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            PostoControle
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            Registro simples de abastecimento · Sem necessidade de conta Google
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8">
          {authStatus.needsSetup ? (
            <form onSubmit={handleSetup} className="space-y-5">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Configuração inicial de acesso
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Defina a senha do Administrador. A senha dos manobristas pode ser gerenciada depois pelo Adm.
                </p>
              </div>

              <div>
                <label
                  htmlFor="setup-admin-name"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Nome do Administrador
                </label>
                <input
                  id="setup-admin-name"
                  type="text"
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  placeholder="Ex.: Carlos Souza"
                  className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="setup-admin-pwd"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Senha do Administrador (Adm)
                </label>
                <input
                  id="setup-admin-pwd"
                  type="password"
                  required
                  minLength={4}
                  autoComplete="new-password"
                  value={setupAdminPwd}
                  onChange={(e) => setSetupAdminPwd(e.target.value)}
                  placeholder="Mínimo 4 caracteres"
                  className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
                />
                <p className="mt-1.5 text-xs text-slate-500">
                  A senha é salva com criptografia e pode ser alterada depois pelo Adm.
                </p>
              </div>

              {error && (
                <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-12 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                <KeyRound className="h-4 w-4" />
                {submitting ? 'Salvando senha...' : 'Salvar senha e acessar'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-5">
              <div>
                <span className="block text-sm font-medium text-slate-700 mb-2">
                  Selecione seu perfil
                </span>
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setRole('manobrista');
                      if (!MANOBRISTA_NAMES.includes(name as (typeof MANOBRISTA_NAMES)[number])) {
                        setName('');
                      }
                      setPassword('');
                      setError('');
                    }}
                    className={`h-11 rounded-md text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      role === 'manobrista'
                        ? 'bg-white text-slate-900 border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <UserCheck className="h-4 w-4" />
                    Manobrista
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRole('admin');
                      setPassword('');
                      setError('');
                    }}
                    className={`h-11 rounded-md text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      role === 'admin'
                        ? 'bg-white text-slate-900 border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <ShieldCheck className="h-4 w-4" />
                    Administrador
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-name"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  {role === 'manobrista' ? 'Seu nome (obrigatório)' : 'Seu nome (opcional)'}
                </label>
                {role === 'manobrista' ? (
                  <select
                    id="login-name"
                    required
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setError('');
                    }}
                    className={`w-full h-11 rounded-lg border border-slate-300 bg-white px-3.5 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900 cursor-pointer ${
                      name ? 'text-slate-900' : 'text-slate-400'
                    }`}
                  >
                    <option value="" disabled>
                      Selecione seu nome
                    </option>
                    {MANOBRISTA_NAMES.map((operatorName) => (
                      <option
                        key={operatorName}
                        value={operatorName}
                        className="text-slate-900"
                      >
                        {operatorName}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="login-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex.: Administrador"
                    className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
                  />
                )}
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  {role === 'admin'
                    ? authStatus.staticMode && !authStatus.hasAdminPassword
                      ? 'Crie a senha de Administrador (primeiro acesso)'
                      : 'Senha de Administrador'
                    : 'Senha de acesso'}
                </label>
                <input
                  id="login-password"
                  type="password"
                  required
                  minLength={
                    role === 'admin' && authStatus.staticMode && !authStatus.hasAdminPassword
                      ? 4
                      : undefined
                  }
                  autoComplete={
                    role === 'admin' && authStatus.staticMode && !authStatus.hasAdminPassword
                      ? 'new-password'
                      : 'current-password'
                  }
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setError('');
                  }}
                  placeholder={
                    role === 'admin' && authStatus.staticMode && !authStatus.hasAdminPassword
                      ? 'Mínimo 4 caracteres'
                      : 'Digite sua senha'
                  }
                  className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
                />
              </div>

              {error && (
                <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-12 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                {submitting
                  ? 'Verificando...'
                  : role === 'admin' && authStatus.staticMode && !authStatus.hasAdminPassword
                    ? 'Criar senha e entrar como Adm'
                    : `Entrar como ${role === 'admin' ? 'Adm' : 'Manobrista'}`}
              </button>
            </form>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-slate-500">
          19 veículos da frota cadastrados · Sincronização em nuvem (Firebase)
        </p>
      </div>
    </div>
  );
}
