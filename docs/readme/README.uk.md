<div align="center">

# Finuance

**Усі твої банківські виписки в одному місці, на твоєму власному сервері.**

[English](../../README.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Polski](README.pl.md) · **Українська**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="hero-dark.svg">
  <img alt="Три файли CSV із двох банків потрапляють у Finuance і стають однією зрозумілою таблицею. Операція, що була у двох файлах, з’являється лише раз." src="hero-light.svg" width="880">
</picture>

**[Спробувати в браузері](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1)** · **[Установити з Docker](#на-власному-сервері-з-docker)** · **[Усі можливості (англійською)](../features.md)**

</div>

Завантаж файли CSV, які твій банк уже пропонує, перетягни їх у Finuance і подивися, куди йдуть твої гроші. Finuance ніколи не просить логін до банку: він читає лише ті файли, які ти йому даєш.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../screenshots/overview-dark.png">
  <img alt="Огляд місяця: доходи, витрати, бюджети та регулярні платежі" src="../screenshots/overview-light.png">
</picture>

## Що вміє Finuance

- 📥 **Читає файл твого банку.** Розпізнає стовпці, дати, валюту й десятковий знак і показує попередній перегляд, перш ніж щось зберегти.
- 🧹 **Зберігає кожну операцію один раз.** Імпортуй період із січня до березня, а потім із лютого до квітня: спільна частина залишиться один раз, разом із твоїми категоріями й нотатками.
- 🔎 **Знаходить будь-яку операцію.** Фільтруй стовпець за допомогою `>100`, `2025-03` або `!кіно`.
- ✨ **Відповідає на запитання.** «Скільки в березні пішло на ресторани?» Асистент, якщо його ввімкнено, знайде відповідь і покаже, звідки взялося число.
- 🔒 **Береже приватність.** Сама база даних відокремлює дані різних людей. Адміністратори бачать кількість записів, але ніколи не бачать чужих грошей.

## На власному сервері, з Docker

Потрібен 64-бітний Linux або Mac із Docker Compose 2.23.1 чи новішим.

```bash
mkdir finuance && cd finuance
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/compose.prod.yaml
curl -fL -o .env https://github.com/x2db736ac85h/Finuance/releases/latest/download/finuance.env.example
sed -n 's/^#> //p' .env | sh     # вписує випадкові паролі
docker compose up -d --wait
openssl rand -base64 18 | tee /dev/stderr | docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin
```

В останній команді вкажи свою адресу електронної пошти; команда виведе твій пароль. Потім відкрий https://localhost і ввійди. Браузер попереджатиме про сертифікат, доки ти [не позначиш його як довірений](../../deploy/docker/README.md#stop-the-certificate-warning).

## Докладніше

Решта — англійською: [повний README](../../README.md), [покрокове встановлення](../../deploy/docker/README.md) і [всі посібники](../README.md). Інтерфейс Finuance доступний і українською.

Finuance безкоштовний, за [ліцензією MIT](../../LICENSE).

> [!NOTE]
> Це машинний переклад, який ще ніхто не перевірив. Бачиш помилку? [Напиши нам](https://github.com/x2db736ac85h/Finuance/issues).
