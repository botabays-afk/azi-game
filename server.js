require("dotenv").config();

const express = require("express");
const http = require("http");
const path = require("path");


const os = require("os");

const { Server } = require("socket.io");
const { startGame } = require("./game/game");

const sellLots = [];

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const telegramToken = process.env.TELEGRAM_BOT_TOKEN;

if (!telegramToken) {
    throw new Error(
        "В файле .env не найден TELEGRAM_BOT_TOKEN"
    );
}

const telegramApi =
    `https://api.telegram.org/bot${telegramToken}`;

let telegramOffset = 0;

async function sendTelegramMessage(chatId, text) {
    await fetch(`${telegramApi}/sendMessage`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            chat_id: chatId,
            text
        })
    });
}

async function startTelegramBot() {
    while (true) {
        try {
            const response = await fetch(
                `${telegramApi}/getUpdates`,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        offset: telegramOffset,
                        timeout: 25,
                        allowed_updates: ["message"]
                    })
                }
            );

            const data = await response.json();

            if (!data.ok) {
                throw new Error(data.description);
            }

            for (const update of data.result) {
                telegramOffset = update.update_id + 1;

                const message = update.message;

                if (!message || !message.text) {
                    continue;
                }

                if (message.text.startsWith("/start")) {
                    await sendTelegramMessage(
                        message.chat.id,
                        "Добро пожаловать в AZI GAME! 👋\n\n" +
                        "Это карточная игра " +
                        "на игровые фишки которые вы сможетепокупатьи продавать.\n" +
                        "Скоро здесь появится кнопка запуска игры."
                    );
                }

                if (message.text.startsWith("/help")) {
                    await sendTelegramMessage(
                        message.chat.id,
                        "Если возник вопрос, " +
                        "напишите сообщение в этот чат."
                    );
                }
            }
        } catch (error) {
            console.error(
                "Ошибка Telegram-бота:",
                error.message
            );

            await new Promise((resolve) => {
                setTimeout(resolve, 3000);
            });
        }
    }
}

startTelegramBot();
const publicPath = path.join(__dirname, "public");

app.use(express.static(publicPath));

app.get("/", (req, res) => {
    res.sendFile(path.join(publicPath, "index.html"));
});

const rooms = [];

io.on("connection", (socket) => {
    sendTables();

        let lastChatMessageAt = 0;

    socket.on("chatMessage", (data) => {
        const now = Date.now();

        if (now - lastChatMessageAt < 700) {
            return;
        }

        if (
            !data ||
            typeof data.text !== "string"
        ) {
            return;
        }

        const text = data.text.trim().slice(0, 200);

        if (!text) {
            return;
        }

        lastChatMessageAt = now;

        io.emit("chatMessage", {
            name:
                typeof data.name === "string"
                    ? data.name.trim().slice(0, 20)
                    : "Игрок",
            avatar:
                typeof data.avatar === "string"
                    ? data.avatar
                    : "👤",
            text,
            time: new Date().toLocaleTimeString(
                "ru-RU",
                {
                    hour: "2-digit",
                    minute: "2-digit"
                }
            )
        });
    });

socket.on("createRoom", ({ bet }) => {
    const room = {
        id: createRoomId(),
        owner: socket.id,
        score: 0,
        bet: bet,        // здесь сохраняем ставку
        bank: bet,       // и банк равен ставке
        players: [
            {
                id: socket.id,
                name: "Игрок 1",
                waiting: false
            }
        ],
        started: false
    };

    rooms.push(room);

    socket.join(String(room.id));

    socket.emit("roomCreated", room);

    sendRoom(room);
    sendTables();
});

    socket.on("joinRoom", (roomId) => {
        const room = findRoom(roomId);

        if (!room) {
            socket.emit("gameError", "Стол не найден.");
            return;
        }

        
        if (room.players.length >= 6) {
            socket.emit("gameError", "Стол заполнен.");
            return;
        }

        const playerExists = room.players.some(
            (player) => player.id === socket.id
        );

        if (!playerExists) {
            room.players.push({
                id: socket.id,
                name: `Игрок ${room.players.length + 1}`,
                waiting: room.started
        });

            
        }

        socket.join(String(room.id));

        socket.emit("roomJoined", room);

        sendRoom(room);
        sendTables();
    });

    socket.on("leaveRoom", (roomId) => {
        const room = findRoom(roomId);

        if (!room) {
            return;
        }

        removePlayerFromRoom(room, socket.id);

        socket.leave(String(room.id));

        if (room.players.length === 0) {
            removeRoom(room.id);
        } else {
            sendRoom(room);
        }

        sendTables();
    });

 socket.on("createSellLot", ({ amount }) => {
        if (amount < 1000) {
            socket.emit("sellLotError", "Минимум 1000 фишек");
            return;
        }
        const lotId = Date.now() + Math.floor(Math.random() * 1000);
        sellLots.push({
            sellerId: socket.id,
            amount,
            lotId,
        });
        io.emit("sellLotsUpdate", sellLots);
    });
    socket.on("requestSellLots", () => {
        socket.emit("sellLotsUpdate", sellLots);
    });


    socket.on("startGame", (roomId) => {
        const room = findRoom(roomId);

        if (!room) {
            socket.emit("gameError", "Стол не найден.");
            return;
        }

        if (room.owner !== socket.id) {
            socket.emit(
                "gameError",
                "Начать игру может только владелец стола."
            );
            return;
        }

        if (room.players.length < 2) {
            socket.emit(
                "gameError",
                "Для начала игры нужно минимум 2 игрока."
            );
            return;
        }

        room.started = true;

        startGame(room);

        sendTables();
        sendGameStarted(room);
    });

    socket.on("disconnect", () => {
        const changedRooms = [];

        rooms.forEach((room) => {
            const playerExists = room.players.some(
                (player) => player.id === socket.id
            );

            if (!playerExists) {
                return;
            }

            removePlayerFromRoom(room, socket.id);
            changedRooms.push(room);
        });

        removeEmptyRooms();

        changedRooms.forEach((room) => {
            if (room.players.length > 0) {
                sendRoom(room);
            }
        });

        sendTables();
    });
});

function findRoom(roomId) {
    return rooms.find((room) => room.id == roomId);
}

function createRoomId() {
    let roomId;

    do {
        roomId = Math.floor(1000 + Math.random() * 9000);
    } while (rooms.some((room) => room.id === roomId));

    return roomId;
}

function removePlayerFromRoom(room, socketId) {
    room.players = room.players.filter(
        (player) => player.id !== socketId
    );

   

    if (
        room.owner === socketId &&
        room.players.length > 0
    ) {
        room.owner = room.players[0].id;
    }
 }


function removeRoom(roomId) {
    const roomIndex = rooms.findIndex(
        (room) => room.id == roomId
    );

    if (roomIndex !== -1) {
        rooms.splice(roomIndex, 1);
    }
}

function removeEmptyRooms() {
    for (let index = rooms.length - 1; index >= 0; index--) {
        if (rooms[index].players.length === 0) {
            rooms.splice(index, 1);
        }
    }
}

function sendTables() {
    io.emit("onlineUpdate", io.engine.clientsCount);

    io.emit(
        "tablesUpdate",
        rooms.map((room) => ({
            id: room.id,
            players: room.players.length,
            score: room.score,
            bet: room.bet,         
            bank: room.bank,       
            started: room.started
        }))
    );
}


function sendRoom(room) {
    io.to(String(room.id)).emit("roomUpdate", {
        id: room.id,
        owner: room.owner,
        score: room.score,
        bet: room.bet,         // добавляем ставку
        bank: room.bank,       // добавляем банк
        started: room.started,
        trumpCard: room.trumpCard,
        players: room.players
    });
}

function sendGameStarted(room) {
    room.players.forEach((currentPlayer) => {

        const safePlayers = room.players.map((player) => ({
            id: player.id,
            name: player.name,
            cards:
                player.id === currentPlayer.id
                    ? player.cards
                    : undefined,
            cardCount: player.cards.length
        }));

        io.to(currentPlayer.id).emit("gameStarted", {
            id: room.id,
            owner: room.owner,
            score: room.score,
            started: room.started,
            trumpCard: room.trumpCard,
            players: safePlayers
        });

    });
}

server.listen(3000, "0.0.0.0", () => {
    console.log("Server started:");
    console.log("http://localhost:3000");

    const networks = os.networkInterfaces();

    Object.values(networks).forEach((addresses) => {
        addresses.forEach((address) => {
            if (
                address.family === "IPv4" &&
                !address.internal
            ) {
                console.log(
                    `http://${address.address}:3000`
                );
            }
        });
    });
});