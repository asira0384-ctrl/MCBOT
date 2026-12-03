import os
import discord
from discord.ext import commands

token = os.getenv('DISCORD_TOKEN')

intents = discord.Intents.default()
intents.message_content = True

bot = commands.Bot(command_prefix='!', intents=intents)

@bot.event
async def on_ready():
    print(f'Logged in as {bot.user} (ID: {bot.user.id})')
    print('------')

@bot.command()
async def create_ticket(ctx):
    # Create a new ticket channel
    ticket_channel = await ctx.guild.create_text_channel(f'ticket-{ctx.author.name}')
    await ticket_channel.set_permissions(ctx.guild.default_role, view_channel=False)
    await ticket_channel.set_permissions(ctx.author, view_channel=True, send_messages=True, read_messages=True)
    await ctx.send(f'Your ticket has been created: {ticket_channel.mention}')

bot.run(token)