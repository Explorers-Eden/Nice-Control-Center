# Build from the repository root (the panel compiles shared code from mod/):
#   docker build -f panel/Dockerfile -t niceron/nicecontrolcenter .

FROM eclipse-temurin:25-jdk AS build
WORKDIR /src
COPY mod/src/main/java mod/src/main/java
COPY mod/src/main/resources/assets/nicecontrolcenter/web mod/src/main/resources/assets/nicecontrolcenter/web
COPY docs/BOSSES.md docs/DUNGEONS.md docs/ROGUE.md docs/SUPPORT.md docs/MODERATION.md docs/
COPY panel panel
WORKDIR /src/panel
RUN --mount=type=cache,target=/root/.gradle ./gradlew shadowJar --no-daemon -q

FROM eclipse-temurin:25-jre
# tini forwards `docker stop` (SIGTERM) to the panel, which then stops the Minecraft server cleanly.
RUN apt-get update && apt-get install -y --no-install-recommends tini curl && rm -rf /var/lib/apt/lists/*
# Ubuntu images ship a user "ubuntu" with uid 1000; the panel takes that uid so existing volumes keep working.
RUN (userdel --remove ubuntu 2>/dev/null || true) \
    && useradd --uid 1000 --create-home --home-dir /home/panel panel \
    && mkdir -p /data/server /data/backups /data/map /data/panel \
    && chown -R panel:panel /data
COPY --from=build /src/panel/build/libs/nice-control-center-panel-*.jar /app/panel.jar
USER panel
WORKDIR /data
# 8080: panel and map; 25565: Minecraft; 2022: SFTP.
EXPOSE 8080 25565 2022
VOLUME ["/data/server", "/data/backups", "/data/map", "/data/panel"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fs http://localhost:8080/api/health || exit 1
# The panel's own Java: a fixed heap limit (25 % of the host's RAM was several GB on a big host) that gives unused
# memory back when idle. PANEL_JAVA_OPTS replaces these in the stack if the panel ever needs more.
ENV PANEL_JAVA_OPTS="-Xmx1536m -XX:+UseG1GC -XX:G1PeriodicGCInterval=60000 -XX:MaxMetaspaceSize=256m"
ENTRYPOINT ["/usr/bin/tini", "--", "sh", "-c", "exec java $PANEL_JAVA_OPTS -jar /app/panel.jar"]
