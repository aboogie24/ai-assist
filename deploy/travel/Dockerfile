# Flight and hotel search as an MCP server, for Nefertiti to call.
#
# This is viajante (https://github.com/felipebasurto/viajante, MIT), started in streamable HTTP mode.
# It needs no API key: it reads Google Flights and Google Hotels pages. It has no sign-in of its own,
# so it must only ever be reachable by the server: never publish its port.
FROM python:3.12-slim

# Without the browser extra: Google Flights and Hotels work over plain HTTP. Booking.com and
# search_explore need Chromium, which this image leaves out.
ARG VIAJANTE_VERSION=1.7.0
RUN pip install --no-cache-dir "viajante[mcp]==${VIAJANTE_VERSION}"

# Cooldowns and consent cookies. Mount a volume here to keep them across restarts.
ENV VIAJANTE_STATE_DIR=/state
RUN useradd --uid 1000 --create-home travel && mkdir /state && chown travel:travel /state
USER 1000:1000
VOLUME /state

EXPOSE 8000
CMD ["viajante-mcp", "--transport", "streamable-http", "--host", "0.0.0.0", "--port", "8000"]
