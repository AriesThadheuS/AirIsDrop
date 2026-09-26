import React from 'react';

export default function StatusBadge({ status, type = 'blue' }) {
    const badgeClass = type === 'green' ? 'badge badge-green' : type === 'purple' ? 'badge badge-purple' : type === 'amber' ? 'badge badge-amber' : type === 'rose' ? 'badge badge-rose' : 'badge badge-blue';
    return (
        <span className={badgeClass}>
            {status}
        </span>
    );
}
