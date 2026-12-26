import React, { useState } from 'react';
import axios from 'axios';
import './FloatingActionButtons.css';

export default function FloatingAIAssistant() {
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [callStatus, setCallStatus] = useState('');
  const [formData, setFormData] = useState({ name: '', phone: '', language: 'marathi', consent: false });

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.consent) {
      setCallStatus('Please accept the privacy consent to request a callback.');
      return;
    }
    setLoading(true);
    setCallStatus('Submitting callback request...');

    try {
      const res = await axios.post('/api/save-lead', {
        name: formData.name,
        phone: formData.phone,
        loanType: 'AI Voice Callback',
        source: 'OmniDM_Floating_Button',
        campaign: 'AI Voice Assistant Request',
        language: formData.language,
        consent: true
      });

      if (res.data?.success) {
        setCallStatus('Request recorded. Our advisor will reach out shortly.');
      }
    } catch (err) {
      const serverMsg = err.response?.data?.message;
      setCallStatus(serverMsg || 'Callback requests are temporarily paused. Please call +91 91756 35165.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fab-wrapper ai-fab">
      {showForm && (
        <div className="fab-form-popup slide-in-bottom">
          <button className="close-btn" type="button" onClick={() => setShowForm(false)} aria-label="Close">×</button>
          <h4>AI Voice Assistant</h4>
          <p>Request an advisor callback</p>
          <form onSubmit={handleSubmit}>
            <input 
              type="text" 
              placeholder="Your Name" 
              required 
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            />
            <input 
              type="tel" 
              placeholder="Phone Number" 
              required 
              value={formData.phone}
              onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
            />
            <select 
              value={formData.language} 
              onChange={(e) => setFormData({ ...formData, language: e.target.value })}
              required
            >
              <option value="marathi">Marathi Agent</option>
              <option value="hindi">Hindi Agent</option>
            </select>
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '12px', color: '#334155', marginBottom: '10px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={formData.consent}
                onChange={(e) => setFormData({ ...formData, consent: e.target.checked })}
                required
                style={{ width: 'auto', marginTop: '2px' }}
              />
              <span>I consent to Avani Loan Services contacting me regarding my loan enquiry.</span>
            </label>
            <button type="submit" disabled={loading} className="ai-submit-btn">
              {loading ? 'Submitting...' : 'Request Callback'}
            </button>
          </form>
          {callStatus && (
            <div className="call-status">
              {callStatus}
            </div>
          )}
        </div>
      )}
      
      <button 
        className="fab-btn ai-bg-color" 
        onClick={() => setShowForm(!showForm)}
        title="Talk to AI Assistant"
      >
        <svg viewBox="0 0 24 24" fill="white" width="32" height="32" xmlns="http://www.w3.org/2000/svg">
          <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/>
          <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/>
        </svg>
      </button>
    </div>
  );
}
