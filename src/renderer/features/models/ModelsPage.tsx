import { Boxes, Cloud, Monitor, Plus } from 'lucide-react';
import { Button, Card, EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge } from '../../components/ui';
import { failure, type ErrorCode } from '../../../shared/result';
import { useModels } from './useModels';
import { idleModelConnectionTest, useModelConnectionTest } from './useModelConnectionTest';

function testMessage(code: ErrorCode) {
  return failure(code).error.message;
}

export function ModelsPage() {
  const models = useModels();
  const tests = useModelConnectionTest();

  return <><PageHeader title="Models" description="One workspace for local and cloud model configurations."
    action={<Button icon={Plus} variant="primary" disabled aria-describedby="model-note">Add model</Button>} />
    {models.status === 'loading' && <LoadingState />}
    {models.status === 'error' && <ErrorState retry={() => window.location.reload()} />}
    {models.status === 'unavailable' && <EmptyState icon={Boxes} title="Desktop data unavailable"
      description="Model configurations can only be loaded from the desktop application." />}
    {models.status === 'ready' && models.page.items.length === 0 && <EmptyState icon={Boxes}
      title="No model configurations loaded" description="Add model and credential setup are not available yet; saved configurations can be tested from this page." />}
    {models.status === 'ready' && models.page.items.length > 0 && <section className="model-list" aria-label="Model configurations">
      {models.page.items.map((model) => {
        const testState = tests.states[model.id] ?? idleModelConnectionTest;
        const testing = testState.status === 'testing';
        const badge = testState.status === 'success' ? 'Connected'
          : testState.status === 'error' ? 'Failed'
            : testState.status === 'cancelled' ? 'Cancelled'
              : testState.status === 'testing' ? 'Testing' : 'Saved';
        const tone = testState.status === 'success' ? 'success'
          : testState.status === 'error' ? 'danger'
            : testState.status === 'testing' || testState.status === 'cancelled' ? 'warning' : 'neutral';
        const action = testState.status === 'success' ? 'Test again'
          : testState.status === 'error' || testState.status === 'cancelled' ? 'Retry test'
            : testState.status === 'testing' && testState.cancelling ? 'Cancelling'
              : testState.status === 'testing' ? 'Testing' : 'Test connection';

        return <article className="model-row" key={model.id}>
          <div className="model-row-body">
            <h2>{model.name}</h2>
            <p>{model.providerType} · {model.modelName}</p>
            <small>{model.baseUrl}</small>
            <div className="model-actions">
              <Button variant="secondary" onClick={() => void tests.test(model.id)} disabled={testing}>
                {action}
              </Button>
              {testing && <Button variant="ghost" onClick={() => void tests.cancel(model.id)}
                disabled={testState.cancelling}>Cancel</Button>}
            </div>
            {testState.status === 'success' && <p className="model-test-message model-test-success" role="status">
              Connected in {testState.result.latencyMs} ms. Credentials stayed in the desktop process.
            </p>}
            {testState.status === 'error' && <p className="model-test-message model-test-error" role="alert">
              {testMessage(testState.code)}
            </p>}
            {testState.status === 'cancelled' && <p className="model-test-message" role="status">
              Connection test cancelled.
            </p>}
          </div>
          <StatusBadge tone={tone}>{badge}</StatusBadge>
        </article>;
      })}
    </section>}
    <p className="availability-note" id="model-note">Connection tests use the saved configuration and run in the desktop Main process. Add model and credential management remain unavailable.</p>
    <h2 className="section-heading">Provider support</h2><div className="card-grid two-columns">
      <Card title="OpenAI-compatible" icon={Cloud}><StatusBadge tone="success">Connection test</StatusBadge>
        <p>Saved cloud configurations are tested against the provider's models endpoint.</p></Card>
      <Card title="Ollama" icon={Monitor}><StatusBadge tone="success">Connection test</StatusBadge>
        <p>Saved local configurations are tested against the Ollama tags endpoint.</p></Card>
    </div></>;
}
