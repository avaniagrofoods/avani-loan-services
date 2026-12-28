import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import './PortalModules.css';

export default function PortalLogin() {
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await fetch('/api/portal/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'login', username, password })
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 429) {
          setError('Too many failed login attempts. Please wait and try again.');
        } else if (res.status === 503) {
          setError(data.message || 'Session store is temporarily unavailable. Please try again later.');
        } else {
          setError(data.message || 'Invalid username or password.');
        }
        return;
      }
      const perms = data.user?.permissions || [];
      if (perms.includes('BUILDERS_READ')) {
        navigate('/portal/builders');
      } else if (perms.includes('INSTITUTIONAL_READ')) {
        navigate('/portal/institutional');
      } else {
        setError('No portal module permissions assigned to this account.');
      }
    } catch {
      setError('Unable to reach authentication service.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="portal-shell min-h-screen bg-slate-50 flex items-center justify-center px-4 py-12">
      <div className="portal-login-card max-w-md w-full bg-white rounded-xl shadow-md p-8 border border-slate-200">
        <h1 className="text-2xl font-bold text-slate-900 mb-2">AVANI LOAN SERVICES</h1>
        <p className="text-sm text-slate-600 mb-6">Private Builders &amp; Institutional Management Portal</p>

        {error && (
          <div role="alert" className="mb-4 p-3 rounded bg-red-50 border border-red-200 text-red-700 text-sm">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="portal-field">
            <label htmlFor="portal-username" className="block text-sm font-medium text-slate-700 mb-1">
              Authorised Username / Email
            </label>
            <input
              id="portal-username"
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="portal-field">
            <label htmlFor="portal-password" className="block text-sm font-medium text-slate-700 mb-1">
              Password
            </label>
            <div className="relative">
              <input
                id="portal-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 pr-16"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-2 top-2 text-xs text-blue-700 font-medium px-2 py-1"
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="portal-btn-primary w-full py-2.5 px-4 bg-blue-700 hover:bg-blue-800 text-white font-semibold rounded-lg disabled:opacity-50"
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
