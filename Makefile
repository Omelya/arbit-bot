.PHONY: start stop build rebuild

build:
	docker-compose build arbit-bot

rebuild:
	docker-compose build --no-cache arbit-bot

start:
	@echo "Starting databases..."
	docker-compose up -d postgres redis
	@echo "Waiting for databases to be ready..."
	sleep 30
	@echo "Starting application..."
	docker-compose up -d arbit-bot
	@echo "All services started!"

restart-arbit-bot:
	docker-compose restart arbit-bot

stop:
	docker-compose down

shell-arbit-bot:
	docker-compose exec arbit-bot sh
