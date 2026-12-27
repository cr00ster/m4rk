import { symbols, validSymbol } from "../shared/symbols.mjs";

export const SYMBOL_RULES = [
  'For an actual infrastructure component use kind:"system" and "symbol" with one exact key:',
  Object.entries(symbols).map(([key,[name]]) => key === name.toLowerCase() ? key : key+"="+name).join(", ")+".",
  "Show each explicitly named infrastructure component as its own node, including hosting platforms such as Kubernetes. Do not fold a named component into another node's subtitle. Do not invent extra components.",
  "Choose by role. PostgreSQL or MongoDB → database, Redis → cache, Kafka → stream, SQS or RabbitMQ → queue, S3 → storage, Kubernetes → cluster, load balancer → balancer, API gateway → api, application backend → service.",
  "Use a symbol only on a component, never on an action, decision, person, label or edge. 'Write to DB' is a step. 'Orders DB' is a system. Omit symbol when unsure. Use none to remove a symbol. Keep specific technology names in component labels.",
].join("\n");

// Ordered, word-bounded matches. A role like "Redis queue" takes priority
// over a product's typical use. Do not match incidental words in a sentence.
const roles = [
  ["vector", /vector (?:store|db|database|index)|pgvector|pinecone|qdrant|weaviate|milvus/],
  ["balancer", /load balanc(?:er|ing)|alb|nlb|elb|haproxy/],
  ["api", /api (?:gateway|server)|api management|apigw|apigee|kong gateway/],
  ["cluster", /kubernetes|k8s|eks|aks|gke|k3s|openshift/],
  ["identity", /identity (?:provider|service)|idp|oidc|keycloak|auth0|cognito|iam|sso/],
  ["key", /kms|hsm|key vault|key management|secrets manager|vault/],
  ["security", /security service|certificate|tls|mtls/],
  ["firewall", /firewall|waf|security group/],
  ["vpn", /vpn|wireguard|ipsec/],
  ["web", /web (?:app|client|ui|portal)|website|browser|front ?end/],
  ["mobile", /mobile (?:app|client)|ios|android/],
  ["storage", /object (?:storage|store)|blob storage|s3|bucket|gcs|minio/],
  ["disk", /disk|volume|ebs|ssd|nas/],
  ["queue", /queue|sqs|rabbitmq|dead letter|dlq/],
  ["stream", /kafka|event (?:bus|stream|hub)|kinesis|pub sub|pulsar|nats/],
  ["cache", /cache|memcached|valkey|redis/],
  ["database", /database|db|sql|postgres(?:ql)?|mysql|mariadb|mongodb|dynamodb|cassandra|sqlite|aurora|rds|cockroachdb|clickhouse|neo4j/],
  ["container", /container|docker|pod|ecs|fargate/],
  ["vm", /virtual machine|vm|ec2/],
  ["gpu", /gpu|cuda/],
  ["model", /llm|inference|language model|ai model|deepseek/],
  ["chain", /blockchain|ethereum|solana|smart contract/],
  ["wallet", /wallet/], ["bank", /bank/], ["ledger", /ledger/],
  ["router", /router/], ["switch", /network switch/], ["internet", /internet/],
  ["webhook", /webhook/], ["cloud", /cloud|aws|azure|gcp/],
  ["api", /api|rest endpoint|graphql/], ["service", /microservice|service|backend|worker/],
  ["server", /server|host/], ["cluster", /cluster/],
].map(([key,pattern]) => [key,new RegExp("\\b(?:"+pattern.source+")\\b")]);

const words = value => String(value || "").toLowerCase().replace(/[-_/.]+/g," ").trim();
const detect = value => {
  const text = words(value);
  if (validSymbol(text)) return text;
  if (/\b(?:workers?|consumers?|producers?|processors?)$/.test(text)) return "service";
  if (/\b(?:api|api gateway)$/.test(text)) return "api";
  if (/\b(?:microservice|service|backend)$/.test(text) &&
      !/\b(?:identity|inference|storage|webhook|security|key management)\b/.test(text)) return "service";
  return roles.find(([,pattern]) => pattern.test(text))?.[0];
};
const action = /^(?:add|approve|call|check|clear|connect|create|delete|deliver|deploy|emit|fetch|get|insert|load into|notify|open|post|process|publish|push|query|read|receive|reject|request|retry|route|save|send|settle|sign|store|submit|sync|update|validate|verify|write)\b/;

export function assignSymbols(graph, raw, previous, prompt = "") {
  const old = new Map(previous?.nodes?.map(n => [n.id,n]));
  const plain = /\b(?:no|without|remove all)\s+(?:infra(?:structure)?\s+)?(?:icons|symbols)\b/i.test(prompt);
  for (const [i,node] of graph.nodes.entries()) {
    const hint = raw.nodes[i].symbol;
    const prior = old.get(node.id);
    delete node.symbol;
    if (plain || hint === "none" || ["decision","person","note"].includes(node.kind) ||
        node.label.endsWith("?") || action.test(words(node.label))) continue;
    // A verb or a reference to a technology inside a workflow step is not a component.
    if (node.kind === "step" && !hint && !prior?.symbol) continue;
    const same = prior?.label === node.label && prior?.subtitle === node.subtitle;
    const explicit = validSymbol(hint) ? hint : detect(hint);
    const label = detect(node.label);
    // Respect a more specific subtitle on a generic box ("Data store / Redis").
    const sub = detect(node.subtitle);
    const guess = !label || (label === "database" && sub === "vector") ? sub : label;
    const chosen = (same && !hint && prior.symbol) || guess || explicit;
    if (!chosen) continue;
    node.kind = "system";
    node.symbol = chosen;
  }
  return graph;
}
