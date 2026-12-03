import { GuestView } from './components/GuestView';
import { HostView } from './components/HostView';

export function App() {
  const params = new URLSearchParams(window.location.search);
  const roomId = params.get('room')?.trim();

  if (roomId) {
    return <GuestView roomId={roomId} />;
  }

  return <HostView />;
}

export default App;
