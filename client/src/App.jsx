import React, { useReducer, useState } from 'react';
import Header from './components/Header';
import SenderView from './components/SenderView';
import ReceiverView from './components/ReceiverView';
import FsmStateTracker from './components/FsmStateTracker';
import AuditLogView from './components/AuditLogView';
import LocalSqlVault from './components/LocalSqlVault';
import { fsmReducer, initialFSMState, FSM_EVENTS } from './fsm/spatialFSM';

export default function App() {
  const [activeTab, setActiveTab] = useState('sender');
  const [mode, setMode] = useState('SISO'); // SISO vs SIMO
  const [senderName, setSenderName] = useState('aries');

  // Finite State Machine Reducer State Engine
  const [fsmState, dispatchFsm] = useReducer(fsmReducer, initialFSMState);

  const handleResetFsm = () => {
    dispatchFsm({ type: FSM_EVENTS.RESET });
  };

  return (
    <div style={{ maxWidth: '1280px', margin: '0 auto', padding: '1rem' }}>
      {/* Top Header */}
      <Header
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        mode={mode}
        setMode={setMode}
        senderName={senderName}
      />

      {/* Main Content View Switcher */}
      <main style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        {activeTab === 'sender' && (
          <SenderView
            fsmState={fsmState}
            dispatchFsm={dispatchFsm}
            mode={mode}
            senderName={senderName}
          />
        )}

        {activeTab === 'receiver' && (
          <ReceiverView
            fsmState={fsmState}
            dispatchFsm={dispatchFsm}
          />
        )}

        {activeTab === 'fsm' && (
          <FsmStateTracker
            currentState={fsmState.currentState}
            logs={fsmState.logs}
            onReset={handleResetFsm}
          />
        )}

        {activeTab === 'audit' && (
          <AuditLogView />
        )}

        {activeTab === 'local_sql' && (
          <LocalSqlVault />
        )}

        {/* Global FSM Flowchart Tracker Footer bar on Sender/Receiver tabs */}
        {(activeTab === 'sender' || activeTab === 'receiver') && (
          <FsmStateTracker
            currentState={fsmState.currentState}
            logs={fsmState.logs}
            onReset={handleResetFsm}
          />
        )}
      </main>

      {/* Footer info */}
      <footer style={{ marginTop: '3rem', padding: '1.5rem 0', borderTop: '1px solid var(--border-color)', textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
        AirIsDrop Spatial Data Transfer Engine &bull; SISO &amp; SIMO Protocol &bull; Web Audio API Ultrasonic 18kHz–20kHz &bull; Firebase RTDB &bull; MySQL &bull; Dexie.js Local SQL
      </footer>
    </div>
  );
}
