import { Link } from 'react-router-dom';
import { Briefcase, CheckCircle2, FileText, ShieldCheck, ArrowRight } from 'lucide-react';
import LeadForm from '../components/LeadForm';
import { OFFICIAL_BUSINESS } from '../config/officialBusiness';

export default function MsmeWorkingCapitalPage() {
  return (
    <div className="service-page">
      <section className="service-hero" style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%)', color: '#ffffff', padding: '56px 16px' }}>
        <div className="container" style={{ maxWidth: '1120px', margin: '0 auto' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', background: 'rgba(255,255,255,0.12)', padding: '6px 14px', borderRadius: '999px', fontSize: '0.85rem', marginBottom: '16px' }}>
            <Briefcase size={16} aria-hidden="true" />
            <span>MSME &amp; Working Capital Advisory</span>
          </div>
          <h1 style={{ fontSize: 'clamp(1.8rem, 3.5vw, 2.75rem)', fontWeight: 800, marginBottom: '14px', lineHeight: 1.2, color: '#ffffff' }}>
            MSME &amp; Working Capital Loan Coordination
          </h1>
          <p style={{ fontSize: '1.05rem', color: '#e2e8f0', maxWidth: '760px', lineHeight: 1.65 }}>
            Structured documentation and lender coordination for Cash Credit (CC), Overdraft (OD),
            term loans, and working capital facilities across Latur and Maharashtra.
          </p>
          <p style={{ fontSize: '0.9rem', color: '#cbd5e1', marginTop: '12px' }}>
            {OFFICIAL_BUSINESS.name} is an independent loan consultancy / DSA. Final eligibility,
            interest rates, and sanction decisions rest solely with the respective lending institution.
          </p>
        </div>
      </section>

      <section className="container" style={{ maxWidth: '1120px', margin: '40px auto', padding: '0 16px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '32px' }}>
        <div>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 700, color: '#0f172a', marginBottom: '16px' }}>
            Facilities We Coordinate
          </h2>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 28px', display: 'grid', gap: '12px' }}>
            {[
              'Cash Credit (CC) & Overdraft (OD) limits for day-to-day inventory and receivables',
              'MSME / Udyam-registered business term loans for machinery and expansion',
              'Working capital enhancement and renewal documentation support',
              'GST, ITR, and CMA data readiness review prior to lender submission'
            ].map((item) => (
              <li key={item} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', color: '#334155', lineHeight: 1.5 }}>
                <CheckCircle2 size={18} color="#059669" style={{ flexShrink: 0, marginTop: '3px' }} aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>

          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '20px', marginBottom: '24px' }}>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '1.1rem', fontWeight: 700, color: '#0f172a', marginBottom: '12px' }}>
              <FileText size={18} aria-hidden="true" /> Typical Document Checklist
            </h3>
            <ul style={{ margin: 0, paddingLeft: '18px', color: '#475569', display: 'grid', gap: '6px', fontSize: '0.95rem' }}>
              <li>Udyam Registration Certificate &amp; Business KYC</li>
              <li>Last 2–3 years ITR with audited/provisional financials</li>
              <li>Last 12 months GST returns (GSTR-3B / GSTR-1)</li>
              <li>Last 12 months current/CC bank account statements</li>
            </ul>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
            <Link to="/financial-tools/loan/overdraft" className="btn btn-outline" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              Overdraft Calculator <ArrowRight size={15} aria-hidden="true" />
            </Link>
            <Link to="/documents" className="btn btn-outline" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              Document Checklists <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </div>
        </div>

        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px', color: '#334155', fontSize: '0.88rem' }}>
            <ShieldCheck size={16} color="#0284c7" aria-hidden="true" />
            <span>Advisory enquiry — no credit score impact</span>
          </div>
          <LeadForm />
        </div>
      </section>
    </div>
  );
}
