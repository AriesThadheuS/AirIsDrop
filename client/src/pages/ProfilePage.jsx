import React from 'react';

export default function ProfilePage() {
  return (
    <div className="p-6 max-w-6xl mx-auto text-white">
      <h1 className="text-2xl font-bold mb-4">Node Metrics & Analytics</h1>

      {/* Metrics Card */}
      <div className="bg-slate-800 p-4 rounded-lg mb-6">
        <h2 className="text-lg font-semibold text-cyan-400">Node Metrics</h2>
        <p>Status: <span className="text-green-400">ONLINE</span></p>
      </div>

      {/* Recipient & Sender Data Table */}
      <div className="bg-slate-800 p-4 rounded-lg">
        <h2 className="text-lg font-semibold mb-3">Transfer History</h2>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-700 text-gray-400">
              <th className="p-2">Target Node</th>
              <th className="p-2">File Name</th>
              <th className="p-2">Size</th>
              <th className="p-2">Encryption</th>
              <th className="p-2">Mode</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-slate-700/50">
              <td className="p-2">node_8f92a</td>
              <td className="p-2">document.pdf</td>
              <td className="p-2">2.4 MB</td>
              <td className="p-2 text-cyan-400">AES-256-GCM</td>
              <td className="p-2">Spatial</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Activity Timeline */}
      <div className="mt-6 bg-slate-800 p-4 rounded-lg">
        <h2 className="text-lg font-semibold mb-3 text-cyan-400">Activity Timeline</h2>
        <ul className="list-disc pl-5 text-sm text-slate-300">
          <li>Hand profile registered (localStorage: airisdrop_hand_profile)</li>
          <li>SPA routing verified: /sender, /receiver, /profile</li>
          <li>Video viewport: ctx.drawImage + MediaPipe skeleton active</li>
          <li>Backend: PID 28500 (port 8080) with Flyway v1 + CORS</li>
        </ul>
      </div>
    </div>
  );
}
