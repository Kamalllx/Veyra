#!/usr/bin/env bash
# Runs ON the Veyra lite EC2 host via SSM Run Command (see scripts/deploy-aws-lite.mjs).
# Usage: remote-deploy.sh <image-tag> [--seed-if-empty|--reset-demo]
set -euo pipefail
TAG="$1"
MODE="${2:-}"
cd /opt/veyra

TOKEN=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')
REGION=$(curl -fsS -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/placement/region)
param() { aws ssm get-parameter --region "$REGION" --name "$1" --with-decryption --query Parameter.Value --output text; }

REGISTRY=$(param /veyra/lite/registry)
umask 077
cat > .env <<EOF
TAG=$TAG
AWS_REGION=$REGION
REGISTRY=$REGISTRY
LOG_GROUP=$(param /veyra/lite/log-group)
PUBLIC_URL=$(param /veyra/lite/public-url)
SITE_ADDRESS=$(param /veyra/lite/site-address)
INTERNAL_SERVICE_TOKEN=$(param /veyra/lite/internal-token)
AI_PROVIDER=$(param /veyra/lite/ai-provider)
GROQ_API_KEY=$(param /veyra/groq-api-key)
GROQ_MODEL=openai/gpt-oss-120b
SEED_DEMO_PASSWORD=$(param /veyra/lite/demo-password)
EOF

aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
docker compose pull --quiet
docker compose up -d --wait --remove-orphans

if [ "$MODE" = "--reset-demo" ]; then
  docker compose exec -T api node dist/seed.js --reset
elif [ "$MODE" = "--seed-if-empty" ]; then
  USERS=$(docker compose exec -T mongo mongosh --quiet veyra --eval 'db.users.countDocuments()' | tr -d '[:space:]')
  if [ "$USERS" = "0" ]; then docker compose exec -T api node dist/seed.js; fi
fi

docker image prune -f >/dev/null
docker compose ps --format 'table {{.Service}}\t{{.Status}}'
