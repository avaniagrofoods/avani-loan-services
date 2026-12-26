import LeadForm from './LeadForm';

/**
 * Legacy wrapper preserved for route compatibility.
 * HubSpot external script embeds are disabled; all enquiries route through
 * the Google Sheets-only LeadForm (subject to APR-033 LEAD_CAPTURE_HOLD).
 */
export default function HubspotLeadForm(props) {
  return <LeadForm {...props} />;
}
