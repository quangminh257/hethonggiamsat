FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY ["Common/Common.csproj", "Common/"]
COPY ["SensorSimulator/SensorSimulator.csproj", "SensorSimulator/"]
RUN dotnet restore "SensorSimulator/SensorSimulator.csproj"
COPY . .
WORKDIR "/src/SensorSimulator"
RUN dotnet publish "SensorSimulator.csproj" -c Release -o /app/publish

FROM mcr.microsoft.com/dotnet/runtime:10.0 AS final
WORKDIR /app
COPY --from=build /app/publish .
ENV SENSOR_API_URL=http://sensor-api:5000
ENTRYPOINT ["dotnet", "SensorSimulator.dll"]
