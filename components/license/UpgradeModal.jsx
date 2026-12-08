'use client';

/**
 * UpgradeModal
 * Shown when a trial user tries to access a premium feature.
 * Call via the LicenseContext showUpgrade() helper.
 */
export default function UpgradeModal({ featureName, onClose }) {
    return (
        <div className="upgrade-modal-overlay" onClick={onClose}>
            <div
                className="upgrade-modal"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Icon */}
                <div className="upgrade-modal-icon">🔒</div>

                {/* Heading */}
                <h2 className="upgrade-modal-title">Premium Feature</h2>

                {/* Feature name */}
                {featureName && (
                    <p className="upgrade-modal-feature">
                        <strong>{featureName}</strong>
                    </p>
                )}

                {/* Message */}
                <p className="upgrade-modal-message">
                    This feature is not available in the <span className="trial-badge">Trial Edition</span>.
                    Upgrade to unlock all modules, unlimited records, and full access.
                </p>

                {/* Contact */}
                <p className="upgrade-modal-contact">
                    Contact&nbsp;
                    <a href="mailto:info@celerissolutions.in">info@celerissolutions.in</a>
                    &nbsp;to upgrade your license.
                </p>

                {/* Actions */}
                <div className="upgrade-modal-actions">
                    <button className="upgrade-modal-btn-close" onClick={onClose}>
                        Close
                    </button>
                </div>
            </div>

            <style>{`
                .upgrade-modal-overlay {
                    position: fixed;
                    inset: 0;
                    background: rgba(0, 0, 0, 0.65);
                    backdrop-filter: blur(6px);
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    z-index: 99999;
                    animation: umFadeIn 0.2s ease;
                }
                @keyframes umFadeIn {
                    from { opacity: 0; }
                    to   { opacity: 1; }
                }
                .upgrade-modal {
                    background: linear-gradient(135deg, #1e1e2e 0%, #2a2a3e 100%);
                    border: 1px solid rgba(245, 158, 11, 0.4);
                    border-radius: 16px;
                    padding: 36px 40px 28px;
                    max-width: 420px;
                    width: 90%;
                    text-align: center;
                    box-shadow: 0 20px 60px rgba(0,0,0,0.5);
                    animation: umSlideUp 0.25s ease;
                }
                @keyframes umSlideUp {
                    from { transform: translateY(20px); opacity: 0; }
                    to   { transform: translateY(0);    opacity: 1; }
                }
                .upgrade-modal-icon {
                    font-size: 48px;
                    margin-bottom: 12px;
                }
                .upgrade-modal-title {
                    font-size: 22px;
                    font-weight: 700;
                    color: #f59e0b;
                    margin-bottom: 8px;
                }
                .upgrade-modal-feature {
                    font-size: 14px;
                    color: #a5b4fc;
                    margin-bottom: 12px;
                }
                .upgrade-modal-message {
                    font-size: 14px;
                    color: #cbd5e1;
                    line-height: 1.6;
                    margin-bottom: 12px;
                }
                .trial-badge {
                    background: #f59e0b22;
                    color: #f59e0b;
                    border: 1px solid #f59e0b55;
                    border-radius: 4px;
                    padding: 1px 6px;
                    font-size: 12px;
                    font-weight: 600;
                }
                .upgrade-modal-contact {
                    font-size: 13px;
                    color: #94a3b8;
                    margin-bottom: 24px;
                }
                .upgrade-modal-contact a {
                    color: #818cf8;
                    text-decoration: none;
                    font-weight: 600;
                }
                .upgrade-modal-contact a:hover {
                    text-decoration: underline;
                }
                .upgrade-modal-actions {
                    display: flex;
                    justify-content: center;
                }
                .upgrade-modal-btn-close {
                    padding: 10px 32px;
                    background: transparent;
                    border: 1px solid #475569;
                    border-radius: 8px;
                    color: #94a3b8;
                    font-size: 14px;
                    cursor: pointer;
                    transition: all 0.15s;
                }
                .upgrade-modal-btn-close:hover {
                    border-color: #94a3b8;
                    color: #e2e8f0;
                    background: rgba(255,255,255,0.05);
                }
            `}</style>
        </div>
    );
}
