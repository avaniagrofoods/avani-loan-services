import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import './PortalModules.css';

function formatDate(val) {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' });
}

export default function PortalBuilders() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [tableLoading, setTableLoading] = useState(false);
  const [error, setError] = useState('');
  const [durableConfigured, setDurableConfigured] = useState(false);
  const [storageInfo, setStorageInfo] = useState({ atlasConnected: false, storageEngine: '', dataSource: '' });

  // Live Builders Database state
  const [records, setRecords] = useState([]);
  const [metrics, setMetrics] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 1 });
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);
  const [search, setSearch] = useState('');
  const [verificationFilter, setVerificationFilter] = useState('ALL');
  const [readinessFilter, setReadinessFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState('company_name');
  const [sortDir, setSortDir] = useState('asc');
  const [page, setPage] = useState(1);
  const [selectedBuilder, setSelectedBuilder] = useState(null);

  // CMS Page & Blog state
  const [cmsPages, setCmsPages] = useState([]);
  const [cmsPosts, setCmsPosts] = useState([]);
  const [cmsMessage, setCmsMessage] = useState('');
  const [cmsError, setCmsError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pageForm, setPageForm] = useState({ slug: '', title: '', content: '', seoTitle: '', seoDescription: '' });
  const [blogForm, setBlogForm] = useState({ slug: '', title: '', summary: '', content: '', status: 'draft' });

  const loadBuilders = useCallback(async () => {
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
      if (verificationFilter !== 'ALL') params.set('verification_status', verificationFilter);
      if (readinessFilter !== 'ALL') params.set('outreach_readiness', readinessFilter);

      const res = await fetch(`/api/portal/builders?${params.toString()}`, { credentials: 'include' });
      if (res.status === 401) {
        navigate('/portal/login');
        return;
      }
      if (res.status === 403) {
        setError('Access denied: you do not have Builders Database permission.');
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.message || 'Unable to load Builders Database from server.');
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
      setError('Unable to reach Builders Database API. Please retry.');
    } finally {
      setLoading(false);
      setTableLoading(false);
    }
  }, [navigate, page, search, verificationFilter, readinessFilter, sortBy, sortDir]);

  const loadCmsData = useCallback(async () => {
    try {
      const [pRes, bRes] = await Promise.all([
        fetch('/api/cms/admin/pages', { credentials: 'include' }),
        fetch('/api/cms/admin/blog', { credentials: 'include' }),
      ]);
      if (pRes.ok) {
        const pData = await pRes.json();
        setCmsPages(pData.pages || []);
      }
      if (bRes.ok) {
        const bData = await bRes.json();
        setCmsPosts(bData.posts || []);
      }
    } catch {
      // Non-fatal if CMS routes are unavailable
    }
  }, []);

  useEffect(() => {
    loadBuilders();
  }, [loadBuilders]);

  useEffect(() => {
    loadCmsData();
  }, [loadCmsData]);

  async function handleLogout() {
    await fetch('/api/portal/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ action: 'logout' })
    });
    navigate('/portal/login');
  }

  async function handleSavePage(e) {
    e.preventDefault();
    setCmsError('');
    setCmsMessage('');
    if (!pageForm.slug.trim() || !pageForm.title.trim() || pageForm.content.trim().length < 10) {
      setCmsError('Slug, title, and content (min 10 chars) are required.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/cms/admin/pages/${encodeURIComponent(pageForm.slug.trim())}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(pageForm),
      });
      const data = await res.json();
      if (!res.ok) {
        setCmsError(data.message || 'Failed to save page draft.');
      } else {
        setCmsMessage(`Saved draft for "${data.page.slug}".`);
        await loadCmsData();
      }
    } catch {
      setCmsError('Network error saving page draft.');
    } finally {
      setSaving(false);
    }
  }

  async function handlePublishToggle(slug, publish) {
    setCmsError('');
    setCmsMessage('');
    setSaving(true);
    try {
      const res = await fetch(`/api/cms/admin/pages/${encodeURIComponent(slug)}/${publish ? 'publish' : 'unpublish'}`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        setCmsError(data.message || 'Failed to update publication status.');
      } else {
        setCmsMessage(`Page "${slug}" is now ${data.page.status}.`);
        await loadCmsData();
      }
    } catch {
      setCmsError('Network error updating publication status.');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateBlog(e) {
    e.preventDefault();
    setCmsError('');
    setCmsMessage('');
    if (!blogForm.slug.trim() || !blogForm.title.trim() || !blogForm.content.trim()) {
      setCmsError('Blog slug, title, and content are required.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/cms/admin/blog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(blogForm),
      });
      const data = await res.json();
      if (!res.ok) {
        setCmsError(data.message || 'Failed to create blog post.');
      } else {
        setCmsMessage(`Created blog post "${data.post.slug}" (${data.post.status}).`);
        setBlogForm({ slug: '', title: '', summary: '', content: '', status: 'draft' });
        await loadCmsData();
      }
    } catch {
      setCmsError('Network error creating blog post.');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="p-8 text-slate-600">Loading Builders Database...</div>;

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Builders Database &amp; Website CMS Portal</h1>
            <p className="text-sm text-slate-600">
              Private Management Workflow — AVANI LOAN SERVICES
              {lastRefreshedAt && (
                <span className="ml-2 text-xs text-slate-500">
                  (Last refreshed: {new Date(lastRefreshedAt).toLocaleTimeString('en-IN')})
                </span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link to="/portal/institutional" className="px-3 py-2 bg-white border border-slate-300 text-slate-700 rounded-lg text-sm hover:bg-slate-100">
              Institutional DB
            </Link>
            <button onClick={loadBuilders} disabled={tableLoading} className="px-3 py-2 bg-blue-700 text-white rounded-lg text-sm disabled:opacity-50">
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
            <button onClick={loadBuilders} className="px-3 py-1.5 bg-red-700 text-white rounded text-xs font-medium">
              Retry
            </button>
          </div>
        )}

        {!error && metrics && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3" data-testid="builder-metrics-grid">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Total Builders</div>
              <div className="text-2xl font-bold text-slate-900 mt-1" data-testid="metric-total-builders">{metrics.totalBuilders}</div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Active / Outreach Ready</div>
              <div className="text-2xl font-bold text-emerald-700 mt-1" data-testid="metric-active-builders">{metrics.activeBuilders}</div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Verified</div>
              <div className="text-2xl font-bold text-blue-700 mt-1" data-testid="metric-verified-builders">{metrics.verifiedBuilders}</div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Pending Verification</div>
              <div className="text-2xl font-bold text-amber-700 mt-1" data-testid="metric-pending-builders">{metrics.pendingVerification}</div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs font-medium text-slate-500 uppercase">Inactive / Research</div>
              <div className="text-2xl font-bold text-slate-700 mt-1" data-testid="metric-inactive-builders">{metrics.inactiveBuilders}</div>
            </div>
          </div>
        )}

        {!error && (
          <div className="bg-white rounded-xl border border-slate-200 p-4 md:p-6 space-y-4">
            {storageInfo.storageEngine && (
              <div
                data-testid="builder-storage-status"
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

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <input
                type="search"
                aria-label="Search builders"
                placeholder="Search company, ID, city, RERA..."
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
              />
              <select
                aria-label="Filter by verification status"
                value={verificationFilter}
                onChange={(e) => { setVerificationFilter(e.target.value); setPage(1); }}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                <option value="ALL">All Verification Statuses</option>
                <option value="Verified">Verified</option>
                <option value="Unverified_Pending">Unverified Pending</option>
                <option value="Needs_Review">Needs Review</option>
                <option value="Disqualified">Disqualified</option>
              </select>
              <select
                aria-label="Filter by outreach readiness"
                value={readinessFilter}
                onChange={(e) => { setReadinessFilter(e.target.value); setPage(1); }}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                <option value="ALL">All Outreach Statuses</option>
                <option value="APPROVED FOR IMMEDIATE OUTREACH">Immediate Outreach</option>
                <option value="APPROVED AFTER CONTACT CONFIRMATION">After Contact Confirmation</option>
                <option value="RESEARCH REQUIRED">Research Required</option>
                <option value="PENDING">Pending</option>
              </select>
              <select
                aria-label="Sort builders"
                value={`${sortBy}:${sortDir}`}
                onChange={(e) => {
                  const [field, dir] = e.target.value.split(':');
                  setSortBy(field);
                  setSortDir(dir);
                  setPage(1);
                }}
                className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                <option value="company_name:asc">Company Name (A–Z)</option>
                <option value="company_name:desc">Company Name (Z–A)</option>
                <option value="qualification_score:desc">Score (High–Low)</option>
                <option value="city:asc">City (A–Z)</option>
                <option value="updated_at:desc">Recently Updated</option>
              </select>
            </div>

            {tableLoading ? (
              <div className="py-8 text-center text-sm text-slate-500">Loading builder records...</div>
            ) : records.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-500">
                No builder records match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm" data-testid="builders-table">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <th className="py-2 pr-3">Builder ID</th>
                      <th className="py-2 pr-3">Company Name</th>
                      <th className="py-2 pr-3">Location</th>
                      <th className="py-2 pr-3">Contact Person</th>
                      <th className="py-2 pr-3">Verification</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Updated</th>
                      <th className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {records.map((b) => (
                      <tr key={b.builder_id} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-mono text-xs text-slate-600">{b.builder_id}</td>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">{b.company_name}</td>
                        <td className="py-2.5 pr-3 text-slate-600">{[b.city, b.state].filter(Boolean).join(', ') || '—'}</td>
                        <td className="py-2.5 pr-3 text-slate-600">{b.contact_person || '—'}</td>
                        <td className="py-2.5 pr-3">
                          <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${b.verification_status === 'Verified' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                            {b.verification_status}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-xs text-slate-600">{b.record_status}</td>
                        <td className="py-2.5 pr-3 text-xs text-slate-500">{formatDate(b.updated_at)}</td>
                        <td className="py-2.5">
                          <button
                            type="button"
                            onClick={() => setSelectedBuilder(b)}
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

        {selectedBuilder && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50" role="dialog" aria-modal="true" aria-label="Builder record details">
            <div className="bg-white rounded-xl max-w-2xl w-full p-6 space-y-4 max-h-[85vh] overflow-y-auto">
              <div className="flex items-start justify-between gap-4 border-b pb-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">{selectedBuilder.company_name}</h2>
                  <p className="text-xs font-mono text-slate-500">{selectedBuilder.builder_id}</p>
                </div>
                <button type="button" onClick={() => setSelectedBuilder(null)} className="px-2.5 py-1 border rounded text-xs">
                  Close
                </button>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                <div><dt className="text-xs text-slate-500">Brand / Legal Entity</dt><dd className="font-medium">{selectedBuilder.brand_name || selectedBuilder.legal_entity_name || '—'}</dd></div>
                <div><dt className="text-xs text-slate-500">Location</dt><dd>{[selectedBuilder.locality, selectedBuilder.city, selectedBuilder.state].filter(Boolean).join(', ') || '—'}</dd></div>
                <div><dt className="text-xs text-slate-500">Contact Person</dt><dd>{selectedBuilder.contact_person || '—'} {selectedBuilder.contact_designation ? `(${selectedBuilder.contact_designation})` : ''}</dd></div>
                <div><dt className="text-xs text-slate-500">Official Email / Phone</dt><dd>{selectedBuilder.official_email || '—'} {selectedBuilder.official_telephone ? `| ${selectedBuilder.official_telephone}` : ''}</dd></div>
                <div><dt className="text-xs text-slate-500">Verification Status</dt><dd>{selectedBuilder.verification_status}</dd></div>
                <div><dt className="text-xs text-slate-500">Outreach Readiness</dt><dd>{selectedBuilder.outreach_readiness}</dd></div>
                <div><dt className="text-xs text-slate-500">MahaRERA Registration</dt><dd>{selectedBuilder.maharera_registration || '—'}</dd></div>
                <div><dt className="text-xs text-slate-500">Qualification Score</dt><dd>{selectedBuilder.qualification_score ?? '—'} {selectedBuilder.qualification_grade ? `(${selectedBuilder.qualification_grade})` : ''}</dd></div>
                <div><dt className="text-xs text-slate-500">Created</dt><dd>{formatDate(selectedBuilder.created_at)}</dd></div>
                <div><dt className="text-xs text-slate-500">Last Updated</dt><dd>{formatDate(selectedBuilder.updated_at)}</dd></div>
              </dl>
            </div>
          </div>
        )}

        <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
          <h2 className="text-lg font-semibold text-slate-900">Website CMS &amp; Blog Manager</h2>
          {cmsError && <div role="alert" className="p-3 bg-red-50 border border-red-200 text-red-700 rounded text-sm">{cmsError}</div>}
          {cmsMessage && <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded text-sm">{cmsMessage}</div>}

          <form onSubmit={handleSavePage} className="grid grid-cols-1 md:grid-cols-2 gap-3 border-b pb-4">
            <input
              placeholder="Page slug (e.g. home-loan-guide)"
              value={pageForm.slug}
              onChange={(e) => setPageForm({ ...pageForm, slug: e.target.value })}
              className="border rounded px-3 py-2 text-sm"
            />
            <input
              placeholder="Page title"
              value={pageForm.title}
              onChange={(e) => setPageForm({ ...pageForm, title: e.target.value })}
              className="border rounded px-3 py-2 text-sm"
            />
            <input
              placeholder="SEO Title"
              value={pageForm.seoTitle}
              onChange={(e) => setPageForm({ ...pageForm, seoTitle: e.target.value })}
              className="border rounded px-3 py-2 text-sm"
            />
            <input
              placeholder="SEO Description"
              value={pageForm.seoDescription}
              onChange={(e) => setPageForm({ ...pageForm, seoDescription: e.target.value })}
              className="border rounded px-3 py-2 text-sm"
            />
            <textarea
              placeholder="Page content (min 10 chars)"
              value={pageForm.content}
              onChange={(e) => setPageForm({ ...pageForm, content: e.target.value })}
              className="border rounded px-3 py-2 text-sm md:col-span-2"
              rows={3}
            />
            <button disabled={saving} type="submit" className="px-4 py-2 bg-blue-700 text-white rounded text-sm w-fit">
              {saving ? 'Saving...' : 'Save Page Draft'}
            </button>
          </form>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-700">CMS Pages ({cmsPages.length})</h3>
            {cmsPages.length === 0 ? (
              <p className="text-xs text-slate-500">No CMS pages saved yet.</p>
            ) : (
              cmsPages.map((p) => (
                <div key={p.slug} className="flex items-center justify-between border rounded p-2 text-sm">
                  <span><strong>{p.title}</strong> ({p.slug}) — <em>{p.status}</em></span>
                  <div className="space-x-2">
                    <button type="button" onClick={() => setPageForm({ slug: p.slug, title: p.title, content: p.content, seoTitle: p.seoTitle || '', seoDescription: p.seoDescription || '' })} className="px-2 py-1 border rounded text-xs">Edit</button>
                    {p.status !== 'published' ? (
                      <button type="button" onClick={() => handlePublishToggle(p.slug, true)} className="px-2 py-1 bg-emerald-600 text-white rounded text-xs">Publish</button>
                    ) : (
                      <button type="button" onClick={() => handlePublishToggle(p.slug, false)} className="px-2 py-1 bg-amber-600 text-white rounded text-xs">Unpublish</button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleCreateBlog} className="grid grid-cols-1 md:grid-cols-2 gap-3 border-t pt-4">
            <input
              placeholder="Blog slug"
              value={blogForm.slug}
              onChange={(e) => setBlogForm({ ...blogForm, slug: e.target.value })}
              className="border rounded px-3 py-2 text-sm"
            />
            <input
              placeholder="Blog title"
              value={blogForm.title}
              onChange={(e) => setBlogForm({ ...blogForm, title: e.target.value })}
              className="border rounded px-3 py-2 text-sm"
            />
            <textarea
              placeholder="Blog content"
              value={blogForm.content}
              onChange={(e) => setBlogForm({ ...blogForm, content: e.target.value })}
              className="border rounded px-3 py-2 text-sm md:col-span-2"
              rows={2}
            />
            <button disabled={saving} type="submit" className="px-4 py-2 bg-slate-800 text-white rounded text-sm w-fit">
              {saving ? 'Saving...' : `Create Blog Post (${cmsPosts.length} total)`}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
