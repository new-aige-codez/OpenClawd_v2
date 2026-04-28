# OpenClawd Docker Deployment Guide

This guide covers deploying OpenClawd using Docker and Docker Compose for production environments.

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) 20.10+
- [Docker Compose](https://docs.docker.com/compose/install/) 2.0+
- [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/install-guide.html) (optional, for GPU support)
- At least 8GB RAM (16GB+ recommended for larger models)
- 20GB+ disk space (for model storage)

## Quick Start

### 1. Clone and Configure

```bash
# Clone the repository
git clone <repository-url>
cd openclawd

# Copy environment configuration
cp .env.example .env

# Edit configuration (optional - defaults work for Ollama)
nano .env
```

### 2. Start Services

```bash
# Start all services (OpenClawd + Ollama)
# This will automatically pull the default model (llama3.2)
docker-compose up -d

# View logs
docker-compose logs -f

# Check service status
docker-compose ps
```

### 3. Test the API

```bash
# Health check
curl http://localhost:3000/health

# Ready check (Kubernetes-style)
curl http://localhost:3000/ready

# Chat completion (OpenAI-compatible)
curl -X POST http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"messages": [{"role": "user", "content": "Hello!"}]}'

# Streaming chat
curl -X POST http://localhost:3000/v1/chat/stream \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Tell me a joke"}'

# List available models (Ollama only)
curl http://localhost:3000/v1/models
```

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check with provider status |
| `/ready` | GET | Readiness probe (for Kubernetes) |
| `/v1/chat/completions` | POST | OpenAI-compatible chat completion |
| `/v1/chat/stream` | POST | Streaming chat with SSE |
| `/v1/models` | GET | List available models |

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `OPENCLAWD_PORT` | `3000` | Server port (inside container) |
| `OPENCLAWD_HOST` | `0.0.0.0` | Server host binding |
| `OPENCLAWD_PROVIDER` | `ollama` | LLM provider (`ollama`, `openai`, `anthropic`) |
| `OPENCLAWD_MODEL` | `llama3.2` | Default model to use |
| `OPENCLAWD_OLLAMA_URL` | `http://ollama:11434` | Ollama API endpoint |
| `OPENCLAWD_API_KEY` | - | API key for cloud providers |
| `OPENCLAWD_BASE_URL` | - | API base URL for cloud providers |
| `OPENCLAWD_TIMEOUT` | `30000` | Request timeout (ms) |
| `OPENCLAWD_MAX_RETRIES` | `3` | Max retries on failure |
| `OPENCLAWD_HOST_PORT` | `3000` | Host port mapping |
| `OLLAMA_HOST_PORT` | `11434` | Ollama host port mapping |

### Provider Examples

#### Ollama (Default - Local)

```bash
# .env
OPENCLAWD_PROVIDER=ollama
OPENCLAWD_MODEL=llama3.2
```

```bash
docker-compose up -d
```

#### OpenAI (Cloud)

```bash
# .env
OPENCLAWD_PROVIDER=openai
OPENCLAWD_API_KEY=sk-your-openai-api-key
OPENCLAWD_MODEL=gpt-4
```

```bash
# Start only OpenClawd (skip Ollama)
docker-compose up -d openclawd
```

#### Anthropic (Cloud)

```bash
# .env
OPENCLAWD_PROVIDER=anthropic
OPENCLAWD_API_KEY=sk-ant-your-anthropic-api-key
OPENCLAWD_MODEL=claude-3-sonnet-20240229
```

```bash
docker-compose up -d openclawd
```

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        Docker Network                           │
│                     (openclawd-network)                         │
│                                                                 │
│  ┌─────────────────┐          ┌─────────────────────────────┐  │
│  │   openclawd     │  HTTP    │          ollama             │  │
│  │   (Bun runtime) │─────────▶│    (LLM Inference)          │  │
│  │                 │          │                             │  │
│  │  Port: 3000     │          │  Port: 11434                │  │
│  │  /health        │          │  /api/chat                  │  │
│  │  /ready         │          │  /api/tags                  │  │
│  │  /v1/chat/...   │          │  /api/pull                  │  │
│  │  /v1/models     │          │                             │  │
│  └─────────────────┘          └─────────────────────────────┘  │
│         │                              │                        │
│         │                              │                        │
│  ┌──────┴──────────┐                   │                        │
│  │   ollama-init   │───────────────────┘                        │
│  │ (pulls models)  │                                            │
│  └─────────────────┘                                            │
└─────────────────────────────────────────────────────────────────┘
          │                              │
          ▼                              ▼
   ┌─────────────┐              ┌─────────────────┐
   │   Volume    │              │     Volume      │
   │ openclawd-  │              │   ollama-data   │
   │    data     │              │  (model files)  │
   └─────────────┘              └─────────────────┘
```

## Volume Management

### List Volumes

```bash
docker volume ls | grep openclawd
```

### Backup Data

```bash
# Backup Ollama models (can be 10+ GB)
docker run --rm -v ollama-data:/data -v $(pwd):/backup alpine tar czf /backup/ollama-backup.tar.gz /data

# Backup OpenClawd data
docker run --rm -v openclawd-data:/data -v $(pwd):/backup alpine tar czf /backup/openclawd-backup.tar.gz /data
```

### Restore Data

```bash
# Restore Ollama models
docker run --rm -v ollama-data:/data -v $(pwd):/backup alpine sh -c "cd / && tar xzf /backup/ollama-backup.tar.gz"
```

### Clean Up

```bash
# Remove volumes (WARNING: deletes all models)
docker-compose down -v
```

## Health Checks

All services include health checks:

- **OpenClawd**: HTTP GET `/health` every 30 seconds
- **Ollama**: HTTP GET `/api/tags` every 30 seconds
- **ollama-init**: Exits successfully after pulling model

Check health status:

```bash
docker inspect --format='{{.State.Health.Status}}' openclawd
docker inspect --format='{{.State.Health.Status}}' ollama
```

Health check response example:

```json
{
  "status": "healthy",
  "provider": "ollama",
  "model": "llama3.2",
  "providerAvailable": true,
  "uptime": 3600,
  "timestamp": "2026-03-15T10:30:00.000Z"
}
```

## Logging

Logs are configured with rotation (10MB max, 3 files):

```bash
# View all logs
docker-compose logs

# Follow specific service
docker-compose logs -f openclawd

# View last 100 lines
docker-compose logs --tail=100 openclawd

# View Ollama logs
docker-compose logs -f ollama
```

## Resource Management

Default resource limits in `docker-compose.yml`:

| Service | CPU Limit | Memory Limit | CPU Reserved | Memory Reserved |
|---------|-----------|--------------|--------------|-----------------|
| openclawd | 1.0 | 512MB | 0.25 | 128MB |
| ollama | - | - | GPU | - |

Adjust as needed for your hardware.

### GPU Support

The Ollama service is configured for NVIDIA GPU by default. If you don't have a GPU, edit `docker-compose.yml` and remove the GPU reservation:

```yaml
# Comment out or remove this section
# deploy:
#   resources:
#     reservations:
#       devices:
#         - driver: nvidia
#           count: all
#           capabilities: [gpu]
```

## Model Management

### Pull Additional Models

```bash
# Pull a specific model
docker exec -it ollama ollama pull mistral

# Pull with specific tag
docker exec -it ollama ollama pull llama3.2:70b

# List installed models
docker exec -it ollama ollama list

# Remove a model
docker exec -it ollama ollama rm llama2
```

### Change Default Model

```bash
# Set in .env or override at runtime
OPENCLAWD_MODEL=mistral docker-compose up -d
```

## Troubleshooting

### Ollama Connection Issues

```bash
# Check if Ollama is responding
docker exec openclawd curl -s http://ollama:11434/api/tags

# Check network connectivity
docker exec openclawd ping -c 3 ollama

# Restart Ollama
docker-compose restart ollama
```

### GPU Not Detected

```bash
# Verify NVIDIA runtime
docker run --rm --gpus all nvidia/cuda:12.0-base-ubuntu22.04 nvidia-smi

# Check Docker NVIDIA config
docker info | grep -i nvidia

# Ensure NVIDIA Container Toolkit is installed
sudo nvidia-ctk --version
```

### Memory Issues

```bash
# Check container memory usage
docker stats openclawd ollama

# Increase memory limits in docker-compose.yml
# For larger models (70B+), you may need 64GB+ RAM
```

### Model Loading Failures

```bash
# Check Ollama logs
docker-compose logs ollama

# Manually test model
docker exec -it ollama ollama run llama3.2 "Hello"

# Check available disk space
df -h
```

### Container Won't Start

```bash
# Check detailed container logs
docker-compose logs openclawd

# Check exit code
docker inspect openclawd --format='{{.State.ExitCode}}'

# Run interactively for debugging
docker run -it --rm openclawd:latest sh
```

## Production Checklist

- [ ] Set `NODE_ENV=production`
- [ ] Configure resource limits for your hardware
- [ ] Set up volume backups
- [ ] Configure log rotation
- [ ] Enable health check monitoring
- [ ] Review security settings (non-root user, network isolation)
- [ ] Pre-pull required models
- [ ] Test failover scenarios
- [ ] Set up reverse proxy (nginx/traefik) for SSL termination
- [ ] Configure API key authentication if exposing publicly

## Security Considerations

1. **Non-root user**: Containers run as `openclawd` user (UID 1001)
2. **Network isolation**: Services communicate on internal Docker network
3. **API keys**: Store in `.env` file, never commit to version control
4. **Volume permissions**: Data volumes are owned by container user
5. **CORS**: Currently allows all origins (`*`) - restrict in production

### Adding Authentication

For production deployments, put OpenClawd behind a reverse proxy with authentication:

```nginx
# nginx.conf example
server {
    listen 443 ssl;
    server_name api.yourdomain.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        auth_basic "OpenClawd API";
        auth_basic_user_file /etc/nginx/.htpasswd;

        proxy_pass http://openclawd:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

## Upgrading

```bash
# Pull latest images
docker-compose pull

# Rebuild and restart
docker-compose up -d --build

# Clean up old images
docker image prune -f
```

## Scaling

For horizontal scaling with multiple OpenClawd instances:

```yaml
# docker-compose.scale.yml
version: "3.9"
services:
  openclawd:
    deploy:
      replicas: 3
```

```bash
docker-compose -f docker-compose.yml -f docker-compose.scale.yml up -d
```

Note: For multiple Ollama instances, you'll need a load balancer.
