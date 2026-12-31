import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import './PortalModules.css';

function formatDate(val) {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatContactPerson(val) {
  if (!val) return '—';
  if (typeof val === 'string') return val.trim() || '—';
  if (typeof val === 'object') {
    const name = String(
      val.primary_decision_maker_name ||
      val.managing_trustee_name ||
      val.chairman_name ||
      val.director_name ||
      val.secretary_name ||
      val.owner_founder_name ||
      ''
    ).trim();
    const title = String(val.primary_decision_maker_designation || '').trim();
    if (name && title) return `${name} (${title})`;
    return name || title || '—';
  }
  return String(val);
}

export default function PortalInstitutional() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [tableLoading, setTableLoading] = useState(false);
  const [error, setError] = useState('');
  const [durableConfigured, setDurableConfigured] = useState(false);
  const [storageInfo, setStorageInfo] = useState({ atlasConnected: false, storageEngine: '', dataSource: '' });

  const [records, setRecords] = useState([]);
  const [metrics, setMetrics] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 1 });
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [tierFilter, setTierFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState('institution_name');
  const [sortDir, setSortDir] = useState('asc');
  const [page, setPage] = useState(1);
  const [selectedInstitution, setSelectedInstitution] = useState(null);

  const loadInstitutions = useCallback(async () => {
    setTableLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '20',
        sortBy,
        sortDir
      });
      if (search.trim()) params.set('search', search.trim());
      if (typeFilter !== 'all') params.set('type', typeFilter);
      if (tierFilter !== 'ALL') params.set('tier', tierFilter);
      if (statusFilter !== 'ALL') params.set('verification_status', statusFilter);

      const res = await fetch(`/api/portal/institutional?${params.toString()}`, { credentials: 'include' });
      if (res.status === 401) {
        navigate('/portal/login');
        return;
      }
      if (res.status === 403) {
        setError('Access denied: you do not have Institutional Database permission.');
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.message || 'Unable to load Institutional Database from server.');
        return;
      }
      setDurableConfigured(Boolean(data.durableStorageConfigured));
      setStorageInfo({
        atlasConnected: Boolean(data.atlasConnected),
        storageEngine: data.storageEngine || '',
        dataSource: data.dataSource || ''
      });
      setRecords(Array.isArray(data.records) ? data.records : []);
      setMetrics(data.metrics || null);
      setPagination(data.pagination || { page: 1, limit: 20, total: 0, totalPages: 1 });
      setLastRefreshedAt(data.lastRefreshedAt || new Date().toISOString());
    } catch {
      setError('Unable to reach Institutional Database API. Please retry.');
    } finally {
      setLoading(false);
      setTableLoading(false);
    }
  }, [navigate, page, search, typeFilter, tierFilter, statusFilter, sortBy, sortDir]);

  useEffect(() => {
    loadInstitutions();
  }, [loadInstitutions]);

  async function handleLogout() {
    await fetch('/api/portal/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ action: 'logout' })
    });
    navigate('/portal/login');
  }

  if (loading) return <div className="p-8 text-slate-600">Loading Institutional Database...</div>;

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Institutional Database Portal</h1>
            <p className="text-sm text-slate-600">
              Schools &amp; Colleges Management Workflow — AVANI LOAN SERVICES
              {lastRefreshedAt && (
                <span className="ml-2 text-xs text-slate-500">
                  (Last refreshed: {new Date(lastRefreshedAt).toLocaleTimeString('en-IN')})
                </span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link to="/portal/builders" className="px-3 py-2 bg-white border border-slate-300 text-slate-700 rounded-lg text-sm hover:bg-slate-100">
              Builders DB
            </Link>
            <button onClick={loadInstitutions} disabled={tableLoading} className="px-3 py-2 bg-blue-700 text-white rounded-lg text-sm disabled:opacity-50">
              {tableLoading ? 'Refreshing...' : 'Refresh'}
            </button>
            <button onClick={handleLogout} className="px-4 py-2 bg-slate-800 text-white rounded-lg text-sm">
              Logout
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg flex items-center justify-between gap-4">
            <span>{error}</span>
            <button onClick={loadInstitutions} className="px-3 py-1.5 bg-red-700 text-white rounded text-xs font-medium">
              Retry
            </button>
          </div>
        )}

        {!error && metrics && (
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3" data-testid="institutional-metrics-grid">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Total Institutions</div>
              <div className="text-2xl font-bold text-slate-900 mt-1" data-testid="metric-total-institutions">{metrics.totalInstitutions}</div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Schools</div>
              <div className="text-2xl font-bold text-blue-700 mt-1" data-testid="metric-total-schools">{metrics.totalSchools}</div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Colleges</div>
              <div className="text-2xl font-bold text-indigo-700 mt-1" data-testid="metric-total-colleges">{metrics.totalColleges}</div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Active / Verified</div>
              <div className="text-2xl font-bold text-emerald-700 mt-1" data-testid="metric-active-institutions">{metrics.activeInstitutions}</div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">A+ Priority</div>
              <div className="text-2xl font-bold text-amber-700 mt-1" data-testid="metric-aplus-institutions">{metrics.aPlusPriority}</div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Pending</div>
              <div className="text-2xl font-bold text-slate-700 mt-1" data-testid="metric-pending-institutions">{metrics.pendingVerification}</div>
            </div>
          </div>
        )}

        {!error && (
          <div className="bg-white rounded-xl border border-slate-200 p-4 md:p-6 space-y-4">
            {storageInfo.storageEngine && (
              <div
                data-testid="institutional-storage-status"
                className={`p-3 rounded-lg text-xs border ${storageInfo.atlasConnected ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`}
              >
                Data source: <strong>{storageInfo.atlasConnected ? 'Live MongoDB Atlas' : 'Local JSON Fallback (Atlas Disconnected)'}</strong>
                {storageInfo.dataSource ? ` · ${storageInfo.dataSource}` : ''}
              </div>
            )}
            {!durableConfigured && (
              <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 rounded-lg text-xs">
                Read-only database view active. Record mutations require configured durable storage.
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
              <input
                type="search"
                aria-label="Search institutions"
                placeholder="Search institution, ID, city, trust..."
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm md:col-span-2"
              />
              <select
                aria-label="Filter by institution type"
                value={typeFilter}
                onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                <option value="all">All Types (Schools &amp; Colleges)</option>
                <option value="school">Schools</option>
                <option value="college">Colleges</option>
                <option value="Multi-Institution Group">Multi-Institution Groups</option>
              </select>
              <select
                aria-label="Filter by priority tier"
                value={tierFilter}
                onChange={(e) => { setTierFilter(e.target.value); setPage(1); }}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                <option value="ALL">All Priority Tiers</option>
                <option value="A+">Tier A+</option>
                <option value="A">Tier A</option>
              </select>
              <select
                aria-label="Sort institutions"
                value={`${sortBy}:${sortDir}`}
                onChange={(e) => {
                  const [field, dir] = e.target.value.split(':');
                  setSortBy(field);
                  setSortDir(dir);
                  setPage(1);
                }}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                <option value="institution_name:asc">Name (A–Z)</option>
                <option value="institution_name:desc">Name (Z–A)</option>
                <option value="qualification_score:desc">Score (High–Low)</option>
                <option value="state:asc">State (A–Z)</option>
                <option value="updated_at:desc">Recently Updated</option>
              </select>
            </div>

            {tableLoading ? (
              <div className="py-8 text-center text-sm text-slate-500">Loading institutional records...</div>
            ) : records.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-500">
                No institutional records match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm" data-testid="institutional-table">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <th className="py-2 pr-3">ID</th>
                      <th className="py-2 pr-3">Institution Name</th>
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2 pr-3">Location</th>
                      <th className="py-2 pr-3">Tier</th>
                      <th className="py-2 pr-3">Verification</th>
                      <th className="py-2 pr-3">Updated</th>
                      <th className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {records.map((inst) => (
                      <tr key={inst.institution_id} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-mono text-xs text-slate-600">{inst.institution_id}</td>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">{inst.institution_name}</td>
                        <td className="py-2.5 pr-3">
                          <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${inst.institution_type === 'School' ? 'bg-blue-50 text-blue-700' : 'bg-indigo-50 text-indigo-700'}`}>
                            {inst.institution_type}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-600">{[inst.city, inst.state].filter(Boolean).join(', ') || '—'}</td>
                        <td className="py-2.5 pr-3 text-xs font-semibold text-slate-700">{inst.lead_priority_tier || '—'}</td>
                        <td className="py-2.5 pr-3">
                          <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${inst.verification_status === 'Verified' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                            {inst.verification_status}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-xs text-slate-500">{formatDate(inst.updated_at)}</td>
                        <td className="py-2.5">
                          <button
                            type="button"
                            onClick={() => setSelectedInstitution(inst)}
                            className="px-2.5 py-1 border border-slate-300 rounded text-xs text-slate-700 hover:bg-slate-100"
                          >
                            Details
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs text-slate-600">
              <span>
                Showing {records.length} of {pagination.total} matching records (Page {pagination.page} of {pagination.totalPages})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 border border-slate-300 rounded disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                  className="px-3 py-1.5 border border-slate-300 rounded disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}

        {selectedInstitution && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50" role="dialog" aria-modal="true" aria-label="Institution record details">
            <div className="bg-white rounded-xl max-w-2xl w-full p-6 space-y-4 max-h-[85vh] overflow-y-auto">
              <div className="flex items-start justify-between gap-4 border-b pb-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">{selectedInstitution.institution_name}</h2>
                  <p className="text-xs font-mono text-slate-500">{selectedInstitution.institution_id} · {selectedInstitution.institution_type}</p>
                </div>
                <button type="button" onClick={() => setSelectedInstitution(null)} className="px-2.5 py-1 border rounded text-xs">
                  Close
                </button>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                <div><dt className="text-xs text-slate-500">Category / Subcategory</dt><dd>{[selectedInstitution.institution_category, selectedInstitution.subcategory].filter(Boolean).join(' — ') || '—'}</dd></div>
                <div><dt className="text-xs text-slate-500">Parent Trust / Society</dt><dd>{selectedInstitution.parent_trust_society || '—'}</dd></div>
                <div><dt className="text-xs text-slate-500">Location</dt><dd>{[selectedInstitution.city, selectedInstitution.district, selectedInstitution.state].filter(Boolean).join(', ') || '—'}</dd></div>
                <div><dt className="text-xs text-slate-500">Board / Affiliation</dt><dd>{selectedInstitution.board_affiliation || '—'}</dd></div>
                <div><dt className="text-xs text-slate-500">Governance / Contact</dt><dd data-testid="detail-contact-person">{formatContactPerson(selectedInstitution.contact_person)}</dd></div>
                <div><dt className="text-xs text-slate-500">Official Email / Phone</dt><dd>{selectedInstitution.official_email || '—'} {selectedInstitution.official_telephone ? `| ${selectedInstitution.official_telephone}` : ''}</dd></div>
                <div><dt className="text-xs text-slate-500">Verification Status</dt><dd>{selectedInstitution.verification_status}</dd></div>
                <div><dt className="text-xs text-slate-500">Priority Tier / Score</dt><dd>{selectedInstitution.lead_priority_tier || '—'} {selectedInstitution.qualification_score != null ? `(Score: ${selectedInstitution.qualification_score})` : ''}</dd></div>
                <div><dt className="text-xs text-slate-500">Created</dt><dd>{formatDate(selectedInstitution.created_at)}</dd></div>
                <div><dt className="text-xs text-slate-500">Last Updated</dt><dd>{formatDate(selectedInstitution.updated_at)}</dd></div>
              </dl>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
