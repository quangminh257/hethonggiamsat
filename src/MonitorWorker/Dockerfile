FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY ["Common/Common.csproj", "Common/"]
COPY ["MonitorWorker/MonitorWorker.csproj", "MonitorWorker/"]
RUN dotnet restore "MonitorWorker/MonitorWorker.csproj"
COPY . .
WORKDIR "/src/MonitorWorker"
RUN dotnet publish "MonitorWorker.csproj" -c Release -o /app/publish

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS final
WORKDIR /app
COPY --from=build /app/publish .
ENTRYPOINT ["dotnet", "MonitorWorker.dll"]
