import { Link } from 'react-router-dom';
import { RefreshCw, CheckCircle2, Calculator, ShieldCheck, ArrowRight } from 'lucide-react';
import LeadForm from '../components/LeadForm';
import { OFFICIAL_BUSINESS } from '../config/officialBusiness';

export default function BalanceTransferPage() {
  return (
    <div className="service-page">
      <section className="service-hero" style={{ background: 'linear-gradient(135deg, #0f172a 0%, #0f766e 100%)', color: '#ffffff', padding: '56px 16px' }}>
        <div className="container" style={{ maxWidth: '1120px', margin: '0 auto' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', background: 'rgba(255,255,255,0.12)', padding: '6px 14px', borderRadius: '999px', fontSize: '0.85rem', marginBottom: '16px' }}>
            <RefreshCw size={16} aria-hidden="true" />
            <span>Loan Balance Transfer &amp; Top-Up Advisory</span>
          </div>
          <h1 style={{ fontSize: 'clamp(1.8rem, 3.5vw, 2.75rem)', fontWeight: 800, marginBottom: '14px', lineHeight: 1.2, color: '#ffffff' }}>
            Balance Transfer &amp; Refinancing Coordination
          </h1>
          <p style={{ fontSize: '1.05rem', color: '#e2e8f0', maxWidth: '760px', lineHeight: 1.65 }}>
            Compare existing repayment schedules, foreclosure charges, and refinancing options for
            Home Loans, Loan Against Property, and Business Loans with transparent documentation support.
          </p>
          <p style={{ fontSize: '0.9rem', color: '#cbd5e1', marginTop: '12px' }}>
            {OFFICIAL_BUSINESS.name} is an independent loan consultancy / DSA. Final interest rates,
            top-up eligibility, and sanction terms depend on lender underwriting and credit assessment.
          </p>
        </div>
      </section>

      <section className="container" style={{ maxWidth: '1120px', margin: '40px auto', padding: '0 16px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '32px' }}>
        <div>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 700, color: '#0f172a', marginBottom: '16px' }}>
            How Balance Transfer Coordination Works
          </h2>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 28px', display: 'grid', gap: '12px' }}>
            {[
              'Review of your current Loan Outstanding Statement & List of Documents (LOD)',
              'Total cost comparison factoring in processing fees, stamp duty, and foreclosure terms',
              'Coordination for optional Top-Up funding subject to property valuation and FOIR',
              'Step-by-step handover tracking from sanction letter to disbursement'
            ].map((item) => (
              <li key={item} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', color: '#334155', lineHeight: 1.5 }}>
                <CheckCircle2 size={18} color="#059669" style={{ flexShrink: 0, marginTop: '3px' }} aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
            <Link to="/financial-tools/loan/comparison" className="btn btn-outline" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <Calculator size={15} aria-hidden="true" /> Compare Loan Offers <ArrowRight size={15} aria-hidden="true" />
            </Link>
            <Link to="/financial-tools/loan/foreclosure" className="btn btn-outline" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              Foreclosure Calculator <ArrowRight size={15} aria-hidden="true" />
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
