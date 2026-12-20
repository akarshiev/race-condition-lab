# syntax=docker/dockerfile:1
FROM eclipse-temurin:21-jdk-jammy AS build
WORKDIR /app
ADD --checksum=sha256:9776fca62dfc84f312d5c1aff9791f6f3cf56d518a8eca4a3a8dca7a95ef8881 https://repo.maven.apache.org/maven2/org/postgresql/postgresql/42.7.15/postgresql-42.7.15.jar /app/lib/postgresql.jar
COPY src/main/java/ src/main/java/
RUN mkdir -p build/classes && javac --release 21 -cp lib/postgresql.jar -d build/classes src/main/java/lab/*.java

FROM eclipse-temurin:21-jre-jammy
WORKDIR /app
COPY --from=build /app/build/classes build/classes
COPY --from=build /app/lib lib
COPY web web
ENV PORT=8088
USER 10001:10001
EXPOSE 8088
CMD ["java", "-XX:MaxRAMPercentage=70", "-cp", "build/classes:lib/postgresql.jar", "lab.App"]
