# syntax=docker/dockerfile:1.6

# The published @escro/mcp server over stdio. Read-only as built: no wallet secret is set here,
# so the server registers only its read tools. ESCRO_API_URL and ESCRO_RPC_URL come from the
# run environment, and ESCRO_CLUSTER, unset, selects devnet.
FROM public.ecr.aws/docker/library/node:26-alpine

# Equal to this package's version in package.json; the image builds once that version is on npm.
ARG ESCRO_MCP_VERSION=0.2.1

RUN npm install --global --ignore-scripts --omit=dev "@escro/mcp@${ESCRO_MCP_VERSION}" \
 && npm cache clean --force \
 && rm -rf /root/.npm

USER node

ENTRYPOINT ["escro-mcp"]
