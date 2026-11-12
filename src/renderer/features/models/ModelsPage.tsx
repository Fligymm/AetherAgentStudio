import { Boxes, Cloud, Monitor, Plus } from 'lucide-react';
import { Button, Card, EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge } from '../../components/ui';
import { useModels } from './useModels';
export function ModelsPage() {
  const models = useModels();
  return <><PageHeader title="Models" description="One workspace for local and cloud model configurations."
    action={<Button icon={Plus} variant="primary" disabled aria-describedby="model-note">Add model</Button>} />
    {models.status === 'loading' && <LoadingState />}
    {models.status === 'error' && <ErrorState retry={() => window.location.reload()} />}
    {models.status === 'unavailable' && <EmptyState icon={Boxes} title="Desktop data unavailable"
      description="Model configurations can only be loaded from the desktop application." />}
    {models.status === 'ready' && models.page.items.length === 0 && <EmptyState icon={Boxes}
      title="No model configurations loaded" description="Provider configuration, credentials and connection testing are not available yet." />}
    {models.status === 'ready' && models.page.items.length > 0 && <section className="model-list" aria-label="Model configurations">
      {models.page.items.map((model) => <article className="model-row" key={model.id}>
        <div><h2>{model.name}</h2><p>{model.providerType} · {model.modelName}</p>
          <small>{model.baseUrl}</small></div><StatusBadge tone="success">Saved</StatusBadge>
      </article>)}
    </section>}
    <p className="availability-note" id="model-note">Add model is unavailable. No model requests are sent and no credentials are stored.</p>
    <h2 className="section-heading">Planned providers</h2><div className="card-grid two-columns">
      <Card title="OpenAI-compatible" icon={Cloud}><StatusBadge>Planned</StatusBadge><p>Cloud configuration with an explicit data destination.</p></Card>
      <Card title="Ollama" icon={Monitor}><StatusBadge>Planned</StatusBadge><p>Local configuration with independent connection validation.</p></Card>
    </div></>;
}
