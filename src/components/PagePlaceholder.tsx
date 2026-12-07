interface PagePlaceholderProps {
  title: string;
  description: string;
  phase: string;
  upcoming: string[];
}

export default function PagePlaceholder({
  title,
  description,
  phase,
  upcoming,
}: PagePlaceholderProps) {
  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        <span className="phase-badge">{phase} 建设中</span>
      </header>
      <div className="empty-panel">
        <p className="empty-title">页面骨架已就绪，功能将在 {phase} 阶段落地</p>
        <ul className="upcoming-list">
          {upcoming.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
