FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY ["Common/Common.csproj", "Common/"]
COPY ["SensorApi/SensorApi.csproj", "SensorApi/"]
RUN dotnet restore "SensorApi/SensorApi.csproj"
COPY . .
WORKDIR "/src/SensorApi"
RUN dotnet publish "SensorApi.csproj" -c Release -o /app/publish

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS final
WORKDIR /app
COPY --from=build /app/publish .
ENV ASPNETCORE_URLS=http://+:5000
EXPOSE 5000
ENTRYPOINT ["dotnet", "SensorApi.dll"]
