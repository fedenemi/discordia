// apps/web/src/features/chats/ChatsScreen.tsx
import './chats.css';

export function ChatsScreen() {
  return (
    <section className="chats-empty">
      <span className="chats-empty-icon" aria-hidden="true">
        💬
      </span>
      <h2>Chats directos</h2>
      <p>
        Muy pronto vas a poder chatear directo con tus amigos, sin pasar por un
        servidor.
      </p>
    </section>
  );
}
